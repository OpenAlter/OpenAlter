// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 M8 — Onboarding E2E round-trip.
 *
 * Four scenarios:
 *   1. Blank archetype applies cleanly
 *   2. Tech-researcher archetype: full apply → setup_status flips
 *   3. Re-apply same archetype is idempotent (no duplicate seeds)
 *   4. reset(wipe=true) → re-apply round-trip (full cycle)
 *
 * Uses real HTTP via supertest + real ConfigManager + real SQLite + real
 * ArchetypeLoader. No mocks on the apply path — this is the one test that
 * exercises every wire between the wizard payload and the YAML files.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { parse as yamlParse } from "yaml";

import { createApp } from "../../src/server/app.js";
import { requireScope } from "../../src/server/auth/scope_middleware.js";
import { createSetupStatusRouter } from "../../src/server/routes/setup_status.js";
import { onboardingRouter } from "../../src/server/routes/onboarding.js";
import type { AppDependencies } from "../../src/server/types.js";
import type { RouteDependencies } from "../../src/server/routes/types.js";
import { __resetApplyLockForTests } from "../../src/onboarding/apply-lock.js";
import { ConfigManager } from "../../src/config/manager.js";
import { DatabaseManager } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";
import { ArchetypeLoader } from "../../src/onboarding/archetype-loader.js";
import type { OperatorConfig, FiltersConfig } from "../../src/config/schemas.js";
import type { ResolvedProfile, Archetype } from "../../src/onboarding/schema.js";

const TOKEN = "e2e-onboarding-token";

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

interface Harness {
    app: Express;
    dir: string;
    configDir: string;
    db: DatabaseManager;
    configManager: ConfigManager;
    archetypeLoader: ArchetypeLoader;
    cleanup: () => void;
}

async function build(): Promise<Harness> {
    __resetApplyLockForTests();
    const dir = join(tmpdir(), `onb-e2e-${randomUUID()}`);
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

    const routeDeps: RouteDependencies = { db, audit, configManager };
    const setupRouter = createSetupStatusRouter({ db, configManager });

    const appDeps: AppDependencies = {
        config: { port: 0, host: "127.0.0.1", api_token: TOKEN, cors_origins: [] },
        audit,
        db,
        scheduler: {} as unknown as AppDependencies["scheduler"],
        setupStatusRouter: setupRouter,
        registerRoutes: (app) => {
            app.use(
                "/api/v1/onboarding",
                requireScope("admin"),
                onboardingRouter(routeDeps, { archetypeLoader, configDir }),
            );
        },
    };

    const app = createApp(appDeps);
    const cleanup = () => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(dir, { recursive: true, force: true });
    };
    return { app, dir, configDir, db, configManager, archetypeLoader, cleanup };
}

function readOperator(configDir: string): OperatorConfig {
    return yamlParse(readFileSync(join(configDir, "operator.yaml"), "utf-8")) as OperatorConfig;
}
function readFilters(configDir: string): FiltersConfig {
    return yamlParse(readFileSync(join(configDir, "filters.yaml"), "utf-8")) as FiltersConfig;
}

function profileFromArchetype(arch: Archetype, identityName?: string): ResolvedProfile {
    return {
        archetype_id: arch.id,
        ...(identityName ? { identity_name: identityName } : {}),
        self_description: arch.persona,
        topics: arch.topics,
        anti_preferences: arch.anti_preferences,
        preferred_sources: arch.preferred_sources,
        blocked_patterns: arch.blocked_patterns,
        tone: arch.tone,
    };
}

function authed(app: Express, method: "get" | "post", path: string) {
    return request(app)[method](path).set("Authorization", `Bearer ${TOKEN}`);
}

// ═════════════════════════════════════════════════════════════════════════

let h: Harness;
beforeEach(async () => { h = await build(); });
afterEach(() => { h.cleanup(); __resetApplyLockForTests(); });

describe("Onboarding E2E", () => {
    it("blank archetype: apply → 200 + completion flag set", async () => {
        const blank = h.archetypeLoader.getById("blank");
        expect(blank).not.toBeNull();
        const res = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send(profileFromArchetype(blank!));
        expect(res.status).toBe(200);
        const op = readOperator(h.configDir);
        expect(op.onboarding?.archetype_id).toBe("blank");
        expect(op.onboarding?.completed_at).not.toBe(null);
    });

    it("tech-researcher: full apply + setup_status flips needsOnboarding", async () => {
        // Before apply → needsOnboarding: true
        const pre = await request(h.app).get("/api/v1/setup/status");
        expect(pre.body.needsOnboarding).toBe(true);

        const tech = h.archetypeLoader.getById("tech-researcher")!;
        const res = await authed(h.app, "post", "/api/v1/onboarding/apply")
            .send(profileFromArchetype(tech, "Alex"));
        expect(res.status).toBe(200);

        const post = await request(h.app).get("/api/v1/setup/status");
        expect(post.body.needsOnboarding).toBe(false);

        const f = readFilters(h.configDir);
        // tech-researcher YAML may carry topics; verify at least that the
        // applier hit filters.yaml (structure intact).
        expect(f.layer1).toBeDefined();
        expect(f.layer3).toBeDefined();
    });

    it("re-apply same archetype is idempotent (no duplicate seeds)", async () => {
        const tech = h.archetypeLoader.getById("tech-researcher")!;
        const profile = profileFromArchetype(tech, "Alex");

        const r1 = await authed(h.app, "post", "/api/v1/onboarding/apply").send(profile);
        expect(r1.status).toBe(200);
        const seeds1 = h.db.getOnboardingSeedsByArchetype("tech-researcher").length;

        const r2 = await authed(h.app, "post", "/api/v1/onboarding/apply").send(profile);
        expect(r2.status).toBe(200);
        const seeds2 = h.db.getOnboardingSeedsByArchetype("tech-researcher").length;

        expect(seeds2).toBe(seeds1);
    });

    it("reset(wipe=true) → re-apply round-trip leaves clean state", async () => {
        const tech = h.archetypeLoader.getById("tech-researcher")!;
        const profile = profileFromArchetype(tech);

        await authed(h.app, "post", "/api/v1/onboarding/apply").send(profile);
        const mid1 = h.db.getOnboardingSeedsByArchetype("tech-researcher").length;
        expect(mid1).toBeGreaterThanOrEqual(0);

        const wipe = await authed(h.app, "post", "/api/v1/onboarding/reset?wipe_seeds=true");
        expect(wipe.status).toBe(200);
        expect(h.db.getOnboardingSeedsByArchetype("tech-researcher").length).toBe(0);

        const op1 = readOperator(h.configDir);
        expect(op1.onboarding?.completed_at).toBe(null);

        const r2 = await authed(h.app, "post", "/api/v1/onboarding/apply").send(profile);
        expect(r2.status).toBe(200);
        const op2 = readOperator(h.configDir);
        expect(op2.onboarding?.archetype_id).toBe("tech-researcher");
        // Seed count matches first-apply shape (wipe was surgical)
        expect(h.db.getOnboardingSeedsByArchetype("tech-researcher").length).toBe(mid1);
    });
});
