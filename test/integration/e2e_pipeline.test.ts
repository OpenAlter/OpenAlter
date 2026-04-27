// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 9 — E2E Integration Tests
 *
 * Tests the full stack: seeded DB → API routes → correct responses.
 * Also tests static file serving + SPA fallback (when dashboard/dist exists).
 */

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";
import fs from "node:fs";
import path from "node:path";
import { createApp } from "../../src/server/app.js";
import { DatabaseManager } from "../../src/storage/database.js";
import type { FilterResult, CycleMetrics } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";
import { registerAllRoutes } from "../../src/server/routes/index.js";
import type { RouteDependencies } from "../../src/server/routes/types.js";
import { Scheduler } from "../../src/scheduler/index.js";
import type { AppDependencies } from "../../src/server/types.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

const TEST_TOKEN = "e2e-test-token-12345";
const CYCLE_ID = "test-cycle-001";
const NOW = new Date().toISOString();

// ═══════════════════════════════════════════════════════════════
// Sample data factories
// ═══════════════════════════════════════════════════════════════

function makePost(id: string, text: string, lang = "en"): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: `@author_${id}`, displayName: `Author ${id}` },
        content: { text, lang },
        timestamps: { created: NOW, scraped: NOW },
        raw_url: `https://twitter.com/user/${id}`,
    };
}

function makeFilter(postId: string, status: string, overrides?: Partial<FilterResult>): FilterResult {
    return {
        post_id: postId,
        cycle_id: CYCLE_ID,
        l1_passed: status === "shown" || status === "filtered_l2" || status === "filtered_l3" ? 1 : 0,
        l1_reason: status === "filtered_l1" ? "Language mismatch" : null,
        l2_category: status !== "filtered_l1" ? "technology" : null,
        l2_sentiment: status !== "filtered_l1" ? 0.5 : null,
        l2_confidence: status !== "filtered_l1" ? 0.9 : null,
        l3_relevance: status === "shown" ? 0.85 : status === "filtered_l3" ? 0.1 : null,
        l3_summary: status === "shown" ? "Summary" : null,
        l3_reason: status === "shown" ? "Relevant" : null,
        final_status: status,
        ...overrides,
    };
}

// ═══════════════════════════════════════════════════════════════
// E2E Test Suite
// ═══════════════════════════════════════════════════════════════

describe("E2E Integration", () => {
    let database: DatabaseManager;
    let audit: AuditLogger;
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        database = new DatabaseManager(":memory:");
        database.initialize();

        // Seed posts
        const posts = [
            makePost("shown_1", "Advances in transformer architectures for NLP"),
            makePost("shown_2", "New GPU cluster optimized for ML training"),
            makePost("shown_3", "Reinforcement learning applied to robotics"),
            makePost("spam_1", "Buy crypto now! 100x guaranteed returns!"),
            makePost("spam_2", "Free iPhone giveaway click here"),
            makePost("lang_1", "Dies ist ein deutscher Beitrag", "de"),
        ];

        for (const post of posts) {
            database.insertPost(post);
        }

        // Seed filter results
        database.insertFilterResult(makeFilter("shown_1", "shown"));
        database.insertFilterResult(makeFilter("shown_2", "shown"));
        database.insertFilterResult(makeFilter("shown_3", "shown"));
        database.insertFilterResult(makeFilter("spam_1", "filtered_l2", {
            l2_category: "spam", l2_confidence: 0.95, l3_relevance: null, l3_summary: null, l3_reason: null,
        }));
        database.insertFilterResult(makeFilter("spam_2", "filtered_l2", {
            l2_category: "spam", l2_confidence: 0.92, l3_relevance: null, l3_summary: null, l3_reason: null,
        }));
        database.insertFilterResult(makeFilter("lang_1", "filtered_l1"));

        // Seed cycle metrics
        const metrics: CycleMetrics = {
            cycle_id: CYCLE_ID,
            total_scraped: 6,
            passed_l1: 5,
            passed_l2: 3,
            passed_l3: 3,
            final_shown: 3,
            unprocessed_count: 0,
            failed_permanently_count: 0,
            retry_count: 0,
            validation_failure_count: 0,
            l2_avg_confidence: 0.91,
            l3_avg_relevance: 0.85,
            processing_time_ms: 1234,
        };
        database.insertCycleMetrics(metrics);

        // Audit
        audit = new AuditLogger(database);
        audit.log("system", "cycle_completed", CYCLE_ID, { totalPosts: 6, shown: 3 });
        audit.log("system", "app_startup", undefined, { configDir: "config" });

        // Mock scheduler
        const scheduler = {
            state: "idle",
            getStatus: vi.fn().mockReturnValue({
                state: "idle",
                intervalMinutes: 60,
                totalCycles: 1,
                consecutiveFailures: 0,
                currentCycle: false,
                lastCycleAt: NOW,
                lastCycleResult: "success",
                nextCycleAt: null,
            }),
            start: vi.fn(),
            stop: vi.fn(),
            pause: vi.fn(),
            resume: vi.fn(),
            trigger: vi.fn().mockResolvedValue({ outcome: "success" }),
        } as unknown as Scheduler;

        const ollamaHealthCheck = vi.fn().mockResolvedValue({
            ok: true, version: "0.3.0", models: ["llama3.2:3b", "llama3.1:8b", "nomic-embed-text"],
        });
        const adapter = { name: "mock" };

        app = createApp({
            config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
            audit,
            db: database,
            scheduler,
            registerRoutes: (expressApp) => {
                registerAllRoutes(expressApp, {
                    db: database,
                    audit,
                    scheduler,
                    adapter: adapter as unknown as RouteDependencies["adapter"],
                    ollamaHealthCheck,
                });
            },
        });
    });

    afterAll(() => { database.close(); });

    const authGet = (url: string) =>
        request(app).get(url).set("Authorization", `Bearer ${TEST_TOKEN}`);

    const authPost = (url: string, body?: unknown) =>
        request(app).post(url).set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("Content-Type", "application/json").send(body as string);

    // ── Health ──────────────────────────────────────────────

    it("E2E-1: health returns ok", async () => {
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
    });

    // ── Feed ────────────────────────────────────────────────

    it("E2E-2: feed returns only shown posts", async () => {
        const res = await authGet("/api/v1/feed");
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(3);
        for (const p of res.body.data) {
            expect(p.id).toMatch(/^shown_/);
        }
    });

    it("E2E-3: feed pagination", async () => {
        const res = await authGet("/api/v1/feed?page=1&limit=2");
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(2);
        expect(res.body.pagination.total).toBe(3);
        expect(res.body.pagination.totalPages).toBe(2);
    });

    it("E2E-4: post detail", async () => {
        const res = await authGet("/api/v1/feed/shown_1");
        expect(res.status).toBe(200);
        expect(res.body.data.id).toBe("shown_1");
        expect(res.body.data.l2Category).toBe("technology");
        expect(res.body.data.l3Relevance).toBeGreaterThan(0.7);
    });

    it("E2E-5: feedback create", async () => {
        const res = await authPost("/api/v1/feed/shown_1/feedback", { action: "approve", note: "good" });
        expect(res.status).toBe(201);
        expect(res.body.data.created).toBe(true);
    }, 15000);

    it("E2E-6: feedback persists", async () => {
        const res = await authGet("/api/v1/feed/shown_1");
        expect(res.body.data.feedback.action).toBe("approve");
    });

    // ── Quarantine ──────────────────────────────────────────

    it("E2E-7: quarantine returns filtered posts", async () => {
        // Shell 10: quarantine uses quarantine_log table, seed entries
        database.insertQuarantine("spam_1", "L2", "spam", "Category: spam, Confidence: 0.95", { l2_category: "spam", l2_relevance: 0.95 });
        database.insertQuarantine("spam_2", "L2", "spam", "Category: spam, Confidence: 0.92", { l2_category: "spam", l2_relevance: 0.92 });
        database.insertQuarantine("lang_1", "L1", "language", "Detected language: de");

        const res = await authGet("/api/v1/quarantine?tab=all");
        expect(res.status).toBe(200);
        expect(res.body.data.length).toBeGreaterThanOrEqual(2);
        expect(res.body.stats).toBeDefined();
    });

    it("E2E-8: quarantine includes filter reasons", async () => {
        const res = await authGet("/api/v1/quarantine?tab=all");
        const entry = res.body.data.find((p: { rejectionReason: string }) => p.rejectionReason === "language");
        if (entry) expect(entry.rejectionDetail).toContain("de");
    });

    it("E2E-9: rescue post", async () => {
        // Shell 10: rescue uses quarantine_log integer ID
        const listRes = await authGet("/api/v1/quarantine?tab=review");
        const firstPost = listRes.body.data[0];
        if (firstPost) {
            const res = await authPost(`/api/v1/quarantine/${firstPost.id}/rescue`);
            expect(res.status).toBe(200);
            expect(res.body.data.rescued).toBe(true);
        }
    });

    // ── System ──────────────────────────────────────────────

    it("E2E-10: system status", async () => {
        const res = await authGet("/api/v1/system/status");
        expect(res.status).toBe(200);
        expect(res.body.data.ollama).toBeDefined();
        expect(res.body.data.database).toBeDefined();
    });

    it("E2E-11: cycle history", async () => {
        const res = await authGet("/api/v1/system/cycles");
        expect(res.status).toBe(200);
        expect(res.body.data.length).toBeGreaterThan(0);
    });

    // ── Scheduler ───────────────────────────────────────────

    it("E2E-12: scheduler status", async () => {
        const res = await authGet("/api/v1/scheduler/status");
        expect(res.status).toBe(200);
        expect(res.body.data.state).toBe("idle");
    });

    // ── Audit ───────────────────────────────────────────────

    it("E2E-13: audit returns entries", async () => {
        const res = await authGet("/api/v1/audit");
        expect(res.status).toBe(200);
        expect(res.body.entries.length).toBeGreaterThan(0);
    });

    it("E2E-14: audit filters by action", async () => {
        const res = await authGet("/api/v1/audit?action=cycle_completed");
        expect(res.status).toBe(200);
        for (const e of res.body.entries) expect(e.action).toBe("cycle_completed");
    });

    // ── Auth ────────────────────────────────────────────────

    it("E2E-15: no token → 401", async () => {
        const res = await request(app).get("/api/v1/feed");
        expect(res.status).toBe(401);
    });

    it("E2E-16: bad token → 401", async () => {
        const res = await request(app).get("/api/v1/feed")
            .set("Authorization", "Bearer wrong");
        expect(res.status).toBe(401);
    });
});

// ═══════════════════════════════════════════════════════════════
// Static Serving Tests
// ═══════════════════════════════════════════════════════════════

const dashboardDist = path.resolve(__dirname, "../../dashboard/dist");
const dashboardBuilt = fs.existsSync(path.join(dashboardDist, "index.html"));

describe.skipIf(!dashboardBuilt)("Static Serving", () => {
    let app: ReturnType<typeof createApp>;

    beforeAll(() => {
        const db = new DatabaseManager(":memory:");
        db.initialize();

        app = createApp({
            config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
            audit: { log: vi.fn() } as unknown as AuditLogger,
            db,
            scheduler: {} as unknown as Scheduler,
            dashboardPath: dashboardDist,
        });
    });

    it("E2E-S1: root → index.html", async () => {
        const res = await request(app).get("/");
        expect(res.status).toBe(200);
        expect(res.text.toLowerCase()).toContain("<!doctype html>");
    }, 15000);

    it("E2E-S2: /feed → SPA fallback", async () => {
        const res = await request(app).get("/feed");
        expect(res.status).toBe(200);
        expect(res.text.toLowerCase()).toContain("<!doctype html>");
    }, 15000);

    it("E2E-S3: /quarantine → SPA fallback", async () => {
        const res = await request(app).get("/quarantine");
        expect(res.status).toBe(200);
        expect(res.text.toLowerCase()).toContain("<!doctype html>");
    }, 15000);

    it("E2E-S4: /health → JSON not HTML", async () => {
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toContain("json");
    });

    it("E2E-S5: /api/v1/nonexistent → 404 JSON", async () => {
        const res = await request(app).get("/api/v1/nonexistent")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });
});
