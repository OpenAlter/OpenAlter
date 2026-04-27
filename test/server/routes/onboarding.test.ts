// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 M5 — Onboarding route tests.
 *
 * Real ConfigManager + real SQLite (tmpdir) + supertest through the full
 * Express app. Scope guard (requireScope("admin")) is applied at mount.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { parse as yamlParse } from "yaml";

import { createApp } from "../../../src/server/app.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import { onboardingRouter } from "../../../src/server/routes/onboarding.js";
import { __resetApplyLockForTests } from "../../../src/onboarding/apply-lock.js";
import { ConfigManager } from "../../../src/config/manager.js";
import { DatabaseManager } from "../../../src/storage/database.js";
import { AuditLogger } from "../../../src/storage/audit_logger.js";
import { ArchetypeLoader } from "../../../src/onboarding/archetype-loader.js";
import type { OperatorConfig, FiltersConfig } from "../../../src/config/schemas.js";
import type { ResolvedProfile } from "../../../src/onboarding/schema.js";

const ADMIN_TOKEN = "test-admin-token-onboarding";

interface Harness {
    app: Express;
    dir: string;
    configDir: string;
    configManager: ConfigManager;
    db: DatabaseManager;
    audit: AuditLogger;
    cleanup: () => void;
}

function seedConfigs(configDir: string): void {
    writeFileSync(
        join(configDir, "operator.yaml"),
        [
            "security:",
            "  network_mode: local_only",
            "  allowed_endpoints: []",
            "models:",
            "  l2: llama3.2:3b",
            "  l3: llama3.1:8b",
            "  l3_validator: null",
            "  embedding: nomic-embed-text",
            "dashboard:",
            "  bind_address: 127.0.0.1",
            "  port: 3847",
            "identity:",
            "  self_description: ''",
            "  values:",
            "    epistemic: []",
            "    deliberative: []",
            "    ethical_boundaries: []",
            "    communication: []",
            "",
        ].join("\n"),
    );
    writeFileSync(
        join(configDir, "filters.yaml"),
        [
            "layer1:",
            "  muted_accounts: []",
            "  muted_keywords: []",
            "layer2:",
            "  categories:",
            "    filter_out: []",
            "    pass_through: []",
            "layer3:",
            "  interests: {}",
            "",
        ].join("\n"),
    );
    writeFileSync(join(configDir, "platforms.yaml"), "{}\n");
}

async function buildHarness(): Promise<Harness> {
    __resetApplyLockForTests();
    const dir = join(tmpdir(), `onb-route-${randomUUID()}`);
    const configDir = join(dir, "config");
    mkdirSync(configDir, { recursive: true });
    seedConfigs(configDir);

    const db = new DatabaseManager(join(dir, "t.db"));
    db.initialize();
    const audit = new AuditLogger(db);
    const configManager = new ConfigManager(configDir, audit);
    await configManager.loadAll();

    const archetypeLoader = new ArchetypeLoader();
    await archetypeLoader.loadAll();

    const routeDeps: RouteDependencies = {
        db,
        audit,
        configManager,
    };

    const deps: AppDependencies = {
        config: { port: 0, host: "127.0.0.1", api_token: ADMIN_TOKEN, cors_origins: [] },
        audit,
        db,
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use(
                "/api/v1/onboarding",
                requireScope("admin"),
                onboardingRouter(routeDeps, { archetypeLoader, configDir }),
            );
        },
    };

    const app = createApp(deps);
    const cleanup = () => {
        try { db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
    };
    return { app, dir, configDir, configManager, db, audit, cleanup };
}

function readOperator(configDir: string): OperatorConfig {
    return yamlParse(readFileSync(join(configDir, "operator.yaml"), "utf-8")) as OperatorConfig;
}
function readFilters(configDir: string): FiltersConfig {
    return yamlParse(readFileSync(join(configDir, "filters.yaml"), "utf-8")) as FiltersConfig;
}

const VALID_PROFILE: ResolvedProfile = {
    archetype_id: "tech-researcher",
    identity_name: "Alex",
    self_description: "Engineer focused on distributed systems.",
    topics: [
        {
            id: "distributed-systems",
            description: "Consensus, replication, fault tolerance.",
            weight: 0.8,
            keywords: ["raft", "paxos"],
        },
    ],
    anti_preferences: ["crypto pump"],
    preferred_sources: [
        {
            platform: "twitter",
            source_type: "account",
            source_id: "100001",
            name: "@test",
            priority: "high",
            boost: 0.2,
        },
    ],
    blocked_patterns: ["follow for follow"],
    tone: "technical",
};

function authed(app: Express, method: "get" | "post", path: string) {
    return request(app)[method](path).set("Authorization", `Bearer ${ADMIN_TOKEN}`);
}

// ═════════════════════════════════════════════════════════════════════════

let h: Harness;
beforeEach(async () => { h = await buildHarness(); });
afterEach(() => { h.cleanup(); __resetApplyLockForTests(); });

describe("GET /api/v1/onboarding/archetypes", () => {
    it("401 without admin token", async () => {
        const res = await request(h.app).get("/api/v1/onboarding/archetypes");
        expect(res.status).toBe(401);
    });

    it("returns bundled archetypes list", async () => {
        const res = await authed(h.app, "get", "/api/v1/onboarding/archetypes");
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.archetypes)).toBe(true);
        expect(res.body.archetypes.length).toBeGreaterThan(0);
        const ids = res.body.archetypes.map((a: { id: string }) => a.id);
        expect(ids).toContain("tech-researcher");
        expect(ids).toContain("blank");
    });

    it("order is deterministic (sorted by id)", async () => {
        const res1 = await authed(h.app, "get", "/api/v1/onboarding/archetypes");
        const res2 = await authed(h.app, "get", "/api/v1/onboarding/archetypes");
        expect(res1.body.archetypes.map((a: { id: string }) => a.id))
            .toEqual(res2.body.archetypes.map((a: { id: string }) => a.id));
    });
});

describe("POST /api/v1/onboarding/apply", () => {
    it("401 without admin token", async () => {
        const res = await request(h.app)
            .post("/api/v1/onboarding/apply")
            .send(VALID_PROFILE);
        expect(res.status).toBe(401);
    });

    it("400 on invalid body shape", async () => {
        const res = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send({ foo: "bar" });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    it("400 on unknown archetype_id", async () => {
        const res = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send({ ...VALID_PROFILE, archetype_id: "not-a-real-one" });
        expect(res.status).toBe(400);
    });

    it("200 happy path + seeds operator.yaml + filters.yaml + DB", async () => {
        const res = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send(VALID_PROFILE);
        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
        expect(res.body.seeded_counts).toEqual({
            interests: 1,
            muted_keywords: 1,
            filter_out_categories: 1,
            source_priorities: 1,
        });

        const op = readOperator(h.configDir);
        expect(op.identity.name).toBe("Alex");
        expect(op.onboarding?.archetype_id).toBe("tech-researcher");
        expect(op.onboarding?.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        const f = readFilters(h.configDir);
        expect(f.layer1.muted_keywords).toContain("follow for follow");
        expect(f.layer3.interests["distributed-systems"]).toBeDefined();

        const seeds = h.db.getOnboardingSeedsByArchetype("tech-researcher");
        expect(seeds.length).toBe(4);
    });

    it("concurrent Promise.all → exactly one 200 + one 409", async () => {
        const [r1, r2] = await Promise.all([
            authed(h.app, "post", "/api/v1/onboarding/apply").send(VALID_PROFILE),
            authed(h.app, "post", "/api/v1/onboarding/apply").send(VALID_PROFILE),
        ]);
        const codes = [r1.status, r2.status].sort();
        expect(codes).toEqual([200, 409]);
        const loser = r1.status === 409 ? r1 : r2;
        expect(loser.body.error).toBe("CONFLICT");
    });

    it("re-apply (sequential) is idempotent", async () => {
        const r1 = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send(VALID_PROFILE);
        expect(r1.status).toBe(200);
        const r2 = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send(VALID_PROFILE);
        expect(r2.status).toBe(200);
        // No duplicate seeds
        const seeds = h.db.getOnboardingSeedsByArchetype("tech-researcher");
        expect(seeds.length).toBe(4);
        // No duplicate muted keyword
        const f = readFilters(h.configDir);
        expect(f.layer1.muted_keywords.filter((k) => k === "follow for follow").length).toBe(1);
    });
});

describe("POST /api/v1/onboarding/reset", () => {
    it("401 without admin token", async () => {
        const res = await request(h.app).post("/api/v1/onboarding/reset");
        expect(res.status).toBe(401);
    });

    it("flag-only reset preserves filters and seeds", async () => {
        await authed(h.app, "post", "/api/v1/onboarding/apply").send(VALID_PROFILE);
        const res = await authed(h.app, "post", "/api/v1/onboarding/reset");
        expect(res.status).toBe(200);

        const op = readOperator(h.configDir);
        expect(op.onboarding?.completed_at).toBe(null);
        expect(op.onboarding?.archetype_id).toBe(null);

        const f = readFilters(h.configDir);
        expect(f.layer1.muted_keywords).toContain("follow for follow");
        expect(f.layer3.interests["distributed-systems"]).toBeDefined();

        const seeds = h.db.getOnboardingSeedsByArchetype("tech-researcher");
        expect(seeds.length).toBe(4);
    });

    it("wipe_seeds=true removes tagged entries but preserves manual edits", async () => {
        await authed(h.app, "post", "/api/v1/onboarding/apply").send(VALID_PROFILE);

        // Manually add an unrelated muted keyword (NOT tagged)
        await h.configManager.update("filters", (draft) => {
            const f = draft as FiltersConfig;
            f.layer1.muted_keywords.push("manually added");
            return f;
        });

        const res = await authed(h.app, "post", "/api/v1/onboarding/reset?wipe_seeds=true");
        expect(res.status).toBe(200);
        expect(res.body.wiped_counts).toBeDefined();

        const f = readFilters(h.configDir);
        expect(f.layer1.muted_keywords).toContain("manually added");
        expect(f.layer1.muted_keywords).not.toContain("follow for follow");
        expect(f.layer3.interests["distributed-systems"]).toBeUndefined();

        const seeds = h.db.getOnboardingSeedsByArchetype("tech-researcher");
        expect(seeds.length).toBe(0);
    });

    it("wipe via body flag also works", async () => {
        await authed(h.app, "post", "/api/v1/onboarding/apply").send(VALID_PROFILE);
        const res = await authed(h.app, "post", "/api/v1/onboarding/reset")
            .send({ wipe_seeds: true });
        expect(res.status).toBe(200);
        const seeds = h.db.getOnboardingSeedsByArchetype("tech-researcher");
        expect(seeds.length).toBe(0);
    });

    it("reset on fresh install (no archetype) is a no-op", async () => {
        const res = await authed(h.app, "post", "/api/v1/onboarding/reset");
        expect(res.status).toBe(200);
        const op = readOperator(h.configDir);
        expect(op.onboarding?.completed_at).toBe(null);
    });
});
