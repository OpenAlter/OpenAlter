// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — config editor integration
 *
 * Real Express app + real ConfigManager + real SQLite audit logger. Covers:
 *   - PATCH allowlisted path persists value in operator.yaml on disk
 *   - GET /config reflects the patched value
 *   - Each successful PATCH writes a backup file into config/history/
 *   - PATCH denied path logs config.patch_denied audit row to SQLite
 *   - In-memory config object reflects reloaded value after PATCH
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { parse as yamlParse } from "yaml";
import { createApp } from "../../src/server/app.js";
import { registerAllRoutes } from "../../src/server/routes/index.js";
import { DatabaseManager } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";
import { ConfigManager } from "../../src/config/manager.js";
import type { Scheduler } from "../../src/scheduler/index.js";

const ADMIN_TOKEN = "admin-secret-for-config-integration";

function seedOperatorYaml(configDir: string): void {
    const yaml = [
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
        "scheduler:",
        "  enabled: true",
        "  interval_minutes: 30",
        "  max_consecutive_failures: 3",
        "  adapter: file",
        "",
    ].join("\n");
    writeFileSync(join(configDir, "operator.yaml"), yaml, "utf-8");

    writeFileSync(
        join(configDir, "filters.yaml"),
        [
            "layer1:",
            "  muted_accounts: []",
            "  muted_keywords: []",
            "  dedup_window_hours: 48",
            "  dedup_threshold: 0.95",
            "  dedup_window_days: 7",
            "  language_detection: true",
            "  allowed_languages: [cs, en, sk]",
            "layer2:",
            "  categories:",
            "    filter_out: []",
            "    pass_through: []",
            "  model: llama3.2:3b",
            "  threshold: 0.5",
            "  truncate_limit: 2000",
            "  max_output_tokens: 256",
            "layer3:",
            "  interests: {}",
            "  relevance_threshold: 0.3",
            "  model: llama3.1:8b",
            "  rag_top_k: 5",
            "  rag_token_budget: 800",
            "  truncate_limit: 8000",
            "  max_output_tokens: 512",
            "  disagreement_threshold: 0.3",
            "",
        ].join("\n"),
        "utf-8",
    );

    writeFileSync(join(configDir, "platforms.yaml"), "{}\n", "utf-8");
}

describe("Shell 16 config integration", () => {
    let dir: string;
    let configDir: string;
    let db: DatabaseManager;
    let audit: AuditLogger;
    let configManager: ConfigManager;
    let app: ReturnType<typeof createApp>;

    beforeEach(async () => {
        dir = join(tmpdir(), `shell16-config-${randomUUID()}`);
        configDir = join(dir, "config");
        mkdirSync(configDir, { recursive: true });
        seedOperatorYaml(configDir);

        db = new DatabaseManager(join(dir, "t.db"));
        db.initialize();
        audit = new AuditLogger(db);
        configManager = new ConfigManager(configDir);
        await configManager.loadAll();

        app = createApp({
            config: {
                port: 3000,
                host: "127.0.0.1",
                api_token: ADMIN_TOKEN,
                cors_origins: [],
            },
            audit,
            db,
            scheduler: {} as unknown as Scheduler,
            registerRoutes: (a) =>
                registerAllRoutes(a, {
                    db,
                    audit,
                    scheduler: {
                        getState: vi.fn().mockReturnValue({ running: false }),
                    } as unknown as Scheduler,
                    configManager,
                }),
        });
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(dir, { recursive: true, force: true });
    });

    function patch(path: string, value: unknown) {
        return request(app)
            .patch("/api/v1/config")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`)
            .send({ path, value });
    }

    function getConfig() {
        return request(app)
            .get("/api/v1/config")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
    }

    it("PATCH scheduler.interval_minutes persists to disk + reloads in memory", async () => {
        const res = await patch("scheduler.interval_minutes", 45);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ ok: true, restartRequired: true });

        // Disk
        const yaml = yamlParse(
            readFileSync(join(configDir, "operator.yaml"), "utf-8"),
        ) as { scheduler: { interval_minutes: number } };
        expect(yaml.scheduler.interval_minutes).toBe(45);

        // In-memory (reload was called)
        expect(configManager.getOperatorConfig().scheduler.interval_minutes).toBe(45);

        // GET reflects it
        const get = await getConfig();
        expect(get.body.values["scheduler.interval_minutes"]).toBe(45);
    });

    it("two sequential PATCHes write two history backups", async () => {
        await patch("scheduler.interval_minutes", 45);
        await patch("scheduler.interval_minutes", 60);

        const historyDir = join(configDir, "history");
        const backups = readdirSync(historyDir).filter((f) =>
            f.startsWith("operator.yaml.") && f.endsWith(".bak"),
        );
        expect(backups.length).toBeGreaterThanOrEqual(2);
    });

    it("PATCH denied path writes config.patch_denied audit row to SQLite", async () => {
        const res = await patch("server.api_token", "stolen-token");
        expect(res.status).toBe(403);

        const rows = db
            .getRawDatabase()
            .prepare(
                "SELECT actor, action, target FROM audit_log WHERE action = 'config.patch_denied'",
            )
            .all() as Array<{ actor: string; action: string; target: string }>;
        expect(rows).toHaveLength(1);
        expect(rows[0].target).toBe("server.api_token");
        expect(rows[0].actor).toBe("operator");

        // And the YAML was NOT modified
        const yaml = yamlParse(
            readFileSync(join(configDir, "operator.yaml"), "utf-8"),
        ) as { server?: { api_token?: string } };
        expect(yaml.server?.api_token).not.toBe("stolen-token");
    });

    it("PATCH successful write writes config.patch audit row to SQLite", async () => {
        await patch("scheduler.interval_minutes", 45);
        const rows = db
            .getRawDatabase()
            .prepare(
                "SELECT actor, action, target, metadata FROM audit_log WHERE action = 'config.patch'",
            )
            .all() as Array<{ actor: string; action: string; target: string; metadata: string }>;
        expect(rows).toHaveLength(1);
        expect(rows[0].target).toBe("scheduler.interval_minutes");
        const meta = JSON.parse(rows[0].metadata) as { value: number; restart_required: boolean };
        expect(meta.value).toBe(45);
        expect(meta.restart_required).toBe(true);
    });

    it("PATCH schema-invalid value writes config.patch_rejected audit row", async () => {
        const res = await patch("scheduler.interval_minutes", 99999); // >1440 max
        expect(res.status).toBe(400);
        const rows = db
            .getRawDatabase()
            .prepare(
                "SELECT action, target FROM audit_log WHERE action = 'config.patch_rejected'",
            )
            .all() as Array<{ action: string; target: string }>;
        expect(rows).toHaveLength(1);
        expect(rows[0].target).toBe("scheduler.interval_minutes");

        // YAML unchanged
        const yaml = yamlParse(
            readFileSync(join(configDir, "operator.yaml"), "utf-8"),
        ) as { scheduler: { interval_minutes: number } };
        expect(yaml.scheduler.interval_minutes).toBe(30);
    });
});
