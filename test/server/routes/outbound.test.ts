// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11+13 — Outbound API Route Tests
 */
import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { outboundRouter } from "../../../src/server/routes/outbound.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import {
    HashMismatchError,
    RateLimitError,
    EngagementDisabledError,
    NoActiveSessionError,
} from "../../../src/engagement/queue_manager.js";

const TEST_TOKEN = "test-token-outbound";

function createMockDb() {
    return {
        getRawDatabase: vi.fn().mockReturnValue({
            prepare: vi.fn().mockReturnValue({
                run: vi.fn(),
            }),
        }),
    };
}

function createMockQueueManager(overrides = {}) {
    return {
        getPending: vi.fn().mockReturnValue([]),
        getHistory: vi.fn().mockReturnValue([]),
        getStatus: vi.fn().mockReturnValue({
            enabled: true,
            daily_count: 3,
            daily_limit: 10,
            kill_switch_active: false,
        }),
        approve: vi.fn().mockResolvedValue({ success: true, comment_id: "tw_new" }),
        edit: vi.fn().mockResolvedValue({
            success: true,
            boundary_blocked: false,
            updated_text: "edited text",
            filter_report: {},
        }),
        discard: vi.fn().mockResolvedValue(undefined),
        killSwitch: vi.fn().mockResolvedValue({ discarded_count: 2 }),
        ...overrides,
    };
}

function createTestApp(queueManager?: ReturnType<typeof createMockQueueManager>) {
    const db = createMockDb();
    const audit = { log: vi.fn() };
    const qm = queueManager ?? createMockQueueManager();

    const routeDeps: RouteDependencies = {
        db: db as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        queueManager: qm as unknown as RouteDependencies["queueManager"],
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: db as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/outbound", outboundRouter(routeDeps));
        },
    };
    return { app: createApp(deps), db, audit, queueManager: qm };
}

function authPost(app: ReturnType<typeof createApp>, path: string, body?: Record<string, unknown>) {
    const req = request(app)
        .post(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
    if (body !== undefined) req.send(body);
    return req;
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app)
        .get(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
}

// ═══════════════════════════════════════════════════════════════
// Shell 11 tests (preserved)
// ═══════════════════════════════════════════════════════════════

describe("Shell 11: Outbound Filter API", () => {
    it("POST /api/outbound/check clean text → pass", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/check", {
            text: "This is a normal technology article about JavaScript.",
        });
        expect(res.status).toBe(200);
        expect(res.body.passed).toBe(true);
        expect(res.body.action).toBe("pass");
    });

    it("POST /api/outbound/check with email → scrubbed", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/check", {
            text: "Contact me at john@example.com for more info.",
        });
        expect(res.status).toBe(200);
        expect(res.body.report.pii.detected).toBe(true);
        expect(res.body.scrubbed_text).toContain("[EMAIL_REDACTED]");
    });

    it("POST /api/outbound/check requires auth", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .post("/api/v1/outbound/check")
            .send({ text: "test" });
        expect(res.status).toBe(401);
    });

    it("POST /api/outbound/check empty text → 400", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/check", { text: "" });
        expect(res.status).toBe(400);
    });

    it("POST /api/outbound/check missing body → 400", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/check", {});
        expect(res.status).toBe(400);
    });

    it("POST /api/outbound/check response has correct shape", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/check", {
            text: "Normal article text.",
        });
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty("passed");
        expect(res.body).toHaveProperty("action");
        expect(res.body).toHaveProperty("scrubbed_text");
        expect(res.body).toHaveProperty("report");
        expect(res.body.report).toHaveProperty("pii");
        expect(res.body.report).toHaveProperty("boundary");
        expect(res.body.report).toHaveProperty("metadata");
        expect(res.body.report.metadata).toHaveProperty("timing_logged");
    });

    it("POST /api/outbound/check → audit log called", async () => {
        const { app, audit } = createTestApp();
        await authPost(app, "/api/v1/outbound/check", {
            text: "Test text for audit.",
        });
        expect(audit.log).toHaveBeenCalledWith(
            "system",
            "outbound_filter_check",
            undefined,
            expect.objectContaining({
                action: "pass",
                pii_detected: false,
            }),
        );
    });
});

// ═══════════════════════════════════════════════════════════════
// Shell 13 M5 tests (14 new)
// ═══════════════════════════════════════════════════════════════

describe("Shell 13 M5: Queue API Routes", () => {
    // Test #1: GET /outbound returns array
    it("#1: GET /outbound returns pending array", async () => {
        const qm = createMockQueueManager({
            getPending: vi.fn().mockReturnValue([
                { id: 1, proposed_text: "hello", status: "pending" },
            ]),
        });
        const { app } = createTestApp(qm);
        const res = await authGet(app, "/api/v1/outbound");
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body).toHaveLength(1);
    });

    // Test #2: GET /outbound/status returns status object
    it("#2: GET /outbound/status returns status", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/outbound/status");
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty("enabled");
        expect(res.body).toHaveProperty("daily_count");
        expect(res.body).toHaveProperty("daily_limit");
        expect(res.body).toHaveProperty("kill_switch_active");
    });

    // Test #3: GET /outbound/history returns array
    it("#3: GET /outbound/history returns array", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/outbound/history");
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    // Test #4: POST approve — success
    it("#4: POST approve with valid hash → success", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/1/approve", {
            text_hash: "a".repeat(64),
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    // Test #5: POST approve — 409 HashMismatchError
    it("#5: POST approve hash mismatch → 409", async () => {
        const qm = createMockQueueManager({
            approve: vi.fn().mockRejectedValue(new HashMismatchError()),
        });
        const { app } = createTestApp(qm);
        const res = await authPost(app, "/api/v1/outbound/1/approve", {
            text_hash: "b".repeat(64),
        });
        expect(res.status).toBe(409);
        expect(res.body.error).toContain("hash mismatch");
    });

    // Test #6: POST approve — 429 RateLimitError
    it("#6: POST approve rate limit → 429", async () => {
        const qm = createMockQueueManager({
            approve: vi.fn().mockRejectedValue(new RateLimitError(10, 10)),
        });
        const { app } = createTestApp(qm);
        const res = await authPost(app, "/api/v1/outbound/1/approve", {
            text_hash: "c".repeat(64),
        });
        expect(res.status).toBe(429);
        expect(res.body.error).toContain("Rate limit");
    });

    // Test #7: POST approve — 403 EngagementDisabledError
    it("#7: POST approve disabled → 403", async () => {
        const qm = createMockQueueManager({
            approve: vi.fn().mockRejectedValue(new EngagementDisabledError("kill switch")),
        });
        const { app } = createTestApp(qm);
        const res = await authPost(app, "/api/v1/outbound/1/approve", {
            text_hash: "d".repeat(64),
        });
        expect(res.status).toBe(403);
    });

    // Test #8: POST approve — 503 NoActiveSessionError
    it("#8: POST approve no session → 503", async () => {
        const qm = createMockQueueManager({
            approve: vi.fn().mockRejectedValue(new NoActiveSessionError()),
        });
        const { app } = createTestApp(qm);
        const res = await authPost(app, "/api/v1/outbound/1/approve", {
            text_hash: "e".repeat(64),
        });
        expect(res.status).toBe(503);
    });

    // Test #9: POST edit — success
    it("#9: POST edit returns updated text", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/1/edit", {
            text: "Edited reply text",
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body).toHaveProperty("updated_text");
    });

    // Test #10: POST discard — success
    it("#10: POST discard returns success", async () => {
        const { app } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/1/discard");
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    // Test #11: POST kill-switch — success
    it("#11: POST kill-switch returns discarded count", async () => {
        const { app, audit } = createTestApp();
        const res = await authPost(app, "/api/v1/outbound/kill-switch");
        expect(res.status).toBe(200);
        expect(res.body.discarded_count).toBe(2);
        expect(audit.log).toHaveBeenCalledWith(
            "operator", "engagement_kill_switch", undefined, {},
        );
    });

    // Test #12: Auth required on queue endpoints
    it("#12: GET /outbound requires auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/api/v1/outbound");
        expect(res.status).toBe(401);
    });

    // Test #13: filter_report in response entries
    it("#13: GET /outbound entries include filter_report", async () => {
        const qm = createMockQueueManager({
            getPending: vi.fn().mockReturnValue([{
                id: 1,
                proposed_text: "text",
                filter_report: JSON.stringify({ pii: {}, boundary: {} }),
                status: "pending",
            }]),
        });
        const { app } = createTestApp(qm);
        const res = await authGet(app, "/api/v1/outbound");
        expect(res.body[0]).toHaveProperty("filter_report");
    });

    // Test #14: No queueManager → 503
    it("#14: endpoints return 503 when queueManager unavailable", async () => {
        const db = createMockDb();
        const audit = { log: vi.fn() };
        const routeDeps: RouteDependencies = {
            db: db as unknown as RouteDependencies["db"],
            audit: audit as unknown as RouteDependencies["audit"],
            // queueManager: undefined
        };
        const deps: AppDependencies = {
            config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
            audit: audit as unknown as AppDependencies["audit"],
            db: db as unknown as AppDependencies["db"],
            scheduler: {} as unknown as AppDependencies["scheduler"],
            registerRoutes: (app) => {
                app.use("/api/v1/outbound", outboundRouter(routeDeps));
            },
        };
        const app = createApp(deps);
        const res = await authGet(app, "/api/v1/outbound");
        expect(res.status).toBe(503);
    });
});
