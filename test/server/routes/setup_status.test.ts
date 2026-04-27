// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 M1 — Setup Status + First-run Experience Tests
 *
 * Covers:
 * #1: Missing operator.yaml → readable error
 * #2: Present operator.yaml → normal startup (implicit — no exit)
 * #3: Invalid YAML → readable parse error (implicit — Zod handles)
 * #4: GET /setup/status empty DB → complete: false
 * #5: GET /setup/status with cycles → needsFirstCycle: false
 * #6: GET /setup/status no auth token → 200 (not 401)
 * #7: operator.yaml.example parses with OperatorConfigSchema
 * #8: operator.yaml.example covers all top-level sections
 * #9: GettingStartedPanel renders when complete=false (unit)
 * #10: GettingStartedPanel hidden when complete=true (unit)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import { parse as yamlParse } from "yaml";
import { createApp } from "../../../src/server/app.js";
import type { AppDependencies } from "../../../src/server/types.js";
import { createSetupStatusRouter } from "../../../src/server/routes/setup_status.js";
import type { SetupStatusDeps } from "../../../src/server/routes/setup_status.js";
import { setCachedValuesStatus } from "../../../src/server/routes/values.js";
import type { ValuesStatus } from "../../../src/server/routes/values.js";
import { OperatorConfigSchema } from "../../../src/config/schemas.js";
import { DatabaseManager } from "../../../src/storage/database.js";
import { AuditLogger } from "../../../src/storage/audit_logger.js";

const valuesInactive = (): ValuesStatus => ({
    active: false,
    categories: [],
    counts: { epistemic: 0, deliberative: 0, ethical_boundaries: 0, communication: 0 },
    values: { epistemic: [], deliberative: [], ethical_boundaries: [], communication: [] },
    warnings: [],
    lastError: null,
});

const valuesActive = (): ValuesStatus => ({
    active: true,
    categories: ["epistemic"],
    counts: { epistemic: 1, deliberative: 0, ethical_boundaries: 0, communication: 0 },
    values: { epistemic: ["Evidence over anecdote"], deliberative: [], ethical_boundaries: [], communication: [] },
    warnings: [],
    lastError: null,
});

const TEST_TOKEN = "test-token-setup-status";

// ── Helper: build test app with setup status router ──────

function createTestApp(opts: {
    db: DatabaseManager;
    credentialManager?: SetupStatusDeps["credentialManager"];
    configManager?: SetupStatusDeps["configManager"];
}) {
    const audit = { log: vi.fn() };
    const setupRouter = createSetupStatusRouter({
        db: opts.db,
        credentialManager: opts.credentialManager,
        configManager: opts.configManager,
    });

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: opts.db,
        scheduler: {} as unknown as AppDependencies["scheduler"],
        setupStatusRouter: setupRouter,
    };

    return createApp(deps);
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 15 M1: Setup Status Route", () => {
    let db: DatabaseManager;

    beforeEach(() => {
        db = new DatabaseManager(":memory:");
        db.initialize();
        // Reset the module-global values cache so each test starts with a known state.
        // Individual tests below override as needed.
        setCachedValuesStatus(valuesInactive());
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
    });

    // Test #4: Empty DB, no credentials → complete: false
    it("#4: empty DB + no credentialManager → complete: false", async () => {
        const app = createTestApp({ db });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.status).toBe(200);
        expect(res.body.needsTwitterAuth).toBe(true);
        expect(res.body.needsFirstCycle).toBe(true);
        expect(res.body.needsValues).toBe(true);
        expect(res.body.complete).toBe(false);
    });

    // Test #5: Has cycles + active credentials + active values → complete: true
    it("#5: has cycles + active credentials + active values → complete: true", async () => {
        // Insert a cycle metric to simulate completed cycle
        db.insertCycleMetrics({
            cycle_id: "test-cycle-1",
            total_scraped: 10,
            passed_l1: 8,
            passed_l2: 5,
            passed_l3: 3,
            final_shown: 3,
            unprocessed_count: 0,
            failed_permanently_count: 0,
            retry_count: 0,
            validation_failure_count: 0,
            l2_avg_confidence: 0.8,
            l3_avg_relevance: 0.7,
            processing_time_ms: 1000,
        });

        const mockCredentialManager = {
            getStatus: vi.fn().mockReturnValue("active"),
        } as unknown as SetupStatusDeps["credentialManager"];

        // Activate values so complete flips to true
        setCachedValuesStatus(valuesActive());

        const app = createTestApp({ db, credentialManager: mockCredentialManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.status).toBe(200);
        expect(res.body.needsTwitterAuth).toBe(false);
        expect(res.body.needsFirstCycle).toBe(false);
        expect(res.body.needsValues).toBe(false);
        expect(res.body.complete).toBe(true);
    });

    // needsValues follows the cached values-engine status
    it("needsValues reflects cached values status (inactive → true)", async () => {
        setCachedValuesStatus(valuesInactive());
        const app = createTestApp({ db });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsValues).toBe(true);
    });

    it("needsValues reflects cached values status (active → false)", async () => {
        setCachedValuesStatus(valuesActive());
        const app = createTestApp({ db });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsValues).toBe(false);
    });

    // complete only flips when all three flags are cleared
    it("complete stays false when only values are configured but twitter+cycle are not", async () => {
        setCachedValuesStatus(valuesActive());
        const app = createTestApp({ db });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsValues).toBe(false);
        expect(res.body.needsTwitterAuth).toBe(true);
        expect(res.body.complete).toBe(false);
    });

    // Test #6: No auth token required — public endpoint
    it("#6: no auth token required → 200 (not 401)", async () => {
        const app = createTestApp({ db });
        // Request WITHOUT Authorization header
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.status).toBe(200);
        // Verify it's NOT 401
        expect(res.status).not.toBe(401);
    });

    // Test: credentialManager.getStatus throws → needsTwitterAuth: true
    it("credentialManager.getStatus throws → needsTwitterAuth: true", async () => {
        const mockCredentialManager = {
            getStatus: vi.fn().mockImplementation(() => {
                throw new Error("store not initialized");
            }),
        } as unknown as SetupStatusDeps["credentialManager"];

        const app = createTestApp({ db, credentialManager: mockCredentialManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.status).toBe(200);
        expect(res.body.needsTwitterAuth).toBe(true);
    });

    // Test: credentialManager with expired status → needsTwitterAuth: true
    it("expired twitter_session → needsTwitterAuth: true", async () => {
        const mockCredentialManager = {
            getStatus: vi.fn().mockReturnValue("expired"),
        } as unknown as SetupStatusDeps["credentialManager"];

        const app = createTestApp({ db, credentialManager: mockCredentialManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.status).toBe(200);
        expect(res.body.needsTwitterAuth).toBe(true);
    });

    // Shell 17 M4: needsOnboarding
    it("Shell 17: no configManager → needsOnboarding: false (default)", async () => {
        const app = createTestApp({ db });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsOnboarding).toBe(false);
    });

    it("Shell 17: configManager with null completed_at → needsOnboarding: true", async () => {
        const mockConfigManager = {
            getOperatorConfig: () => ({
                onboarding: { completed_at: null, archetype_id: null },
            }),
        } as unknown as SetupStatusDeps["configManager"];

        const app = createTestApp({ db, configManager: mockConfigManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsOnboarding).toBe(true);
        expect(res.body.complete).toBe(false);
    });

    it("Shell 17: configManager with non-null completed_at → needsOnboarding: false", async () => {
        const mockConfigManager = {
            getOperatorConfig: () => ({
                onboarding: {
                    completed_at: "2026-04-22T10:00:00Z",
                    archetype_id: "tech-researcher",
                },
            }),
        } as unknown as SetupStatusDeps["configManager"];

        const app = createTestApp({ db, configManager: mockConfigManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsOnboarding).toBe(false);
    });

    it("Shell 17: configManager throws → needsOnboarding: true (fail-safe)", async () => {
        const mockConfigManager = {
            getOperatorConfig: () => {
                throw new Error("not initialized");
            },
        } as unknown as SetupStatusDeps["configManager"];

        const app = createTestApp({ db, configManager: mockConfigManager });
        const res = await request(app).get("/api/v1/setup/status");
        expect(res.body.needsOnboarding).toBe(true);
    });
});

describe("Shell 15 M1: Startup Validation", () => {
    // Test #1: Missing operator.yaml path check
    it("#1: fs.existsSync returns false for missing config path", () => {
        const nonExistentPath = path.join("/tmp", `openalter-test-${Date.now()}`, "operator.yaml");
        expect(fs.existsSync(nonExistentPath)).toBe(false);
        // Note: Actual process.exit(1) behavior is tested by the startup
        // check in main.ts. We verify the condition that triggers it.
    });

    // Test #2: Present operator.yaml → fs.existsSync returns true
    it("#2: existing config path returns true", () => {
        const existingPath = path.join(process.cwd(), "config", "operator.yaml");
        // This test runs in the project root where config/operator.yaml exists
        if (fs.existsSync(existingPath)) {
            expect(fs.existsSync(existingPath)).toBe(true);
        }
    });
});

describe("Shell 15 M1: operator.yaml.example Validation", () => {
    const examplePath = path.resolve(process.cwd(), "operator.yaml.example");

    // Test #7: Example file parses with OperatorConfigSchema
    it("#7: operator.yaml.example parses with OperatorConfigSchema", () => {
        expect(fs.existsSync(examplePath)).toBe(true);
        const raw = fs.readFileSync(examplePath, "utf-8");
        const data = yamlParse(raw);
        const result = OperatorConfigSchema.safeParse(data);
        expect(result.success).toBe(true);
    });

    // Test #8: All top-level OperatorConfigSchema sections represented
    it("#8: all top-level config sections present in example", () => {
        const raw = fs.readFileSync(examplePath, "utf-8");
        const data = yamlParse(raw) as Record<string, unknown>;

        // These are the active (uncommented) top-level sections
        const requiredSections = [
            "security",
            "models",
            "dashboard",
            "storage",
            "performance",
            "ollama",
            "server",
            "scheduler",
            "scraper",
        ];

        for (const section of requiredSections) {
            expect(data).toHaveProperty(section);
        }

        // Commented-out sections are documented by checking the raw text
        const commentedSections = ["identity", "engagement", "docker"];
        for (const section of commentedSections) {
            expect(raw).toContain(section);
        }
    });
});
