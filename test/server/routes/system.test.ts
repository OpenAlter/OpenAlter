// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 5 — System Route Tests (11 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { systemRouter } from "../../../src/server/routes/system.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

function createMockDb(methods?: Record<string, unknown>) {
    return {
        getFeedPosts: vi.fn().mockReturnValue([]),
        getFeedPostCount: vi.fn().mockReturnValue(0),
        getPostDetail: vi.fn().mockReturnValue(null),
        getFeedback: vi.fn().mockReturnValue(null),
        insertFeedback: vi.fn(),
        updateFeedback: vi.fn(),
        getQuarantinePosts: vi.fn().mockReturnValue([]),
        getQuarantineCount: vi.fn().mockReturnValue(0),
        rescuePost: vi.fn(),
        getCycleHistory: vi.fn().mockReturnValue([]),
        getAuditLog: vi.fn().mockReturnValue([]),
        getAuditLogCount: vi.fn().mockReturnValue(0),
        getSystemStats: vi.fn().mockReturnValue({ postCount: 100, feedbackCount: 5, cycleCount: 10 }),
        ...methods,
    };
}

function createMockScheduler(overrides?: Record<string, unknown>) {
    return {
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn().mockResolvedValue(undefined),
        trigger: vi.fn().mockResolvedValue({ success: true, outcome: "complete", durationMs: 100 }),
        pause: vi.fn(),
        resume: vi.fn(),
        getStatus: vi.fn().mockReturnValue({
            state: "idle",
            currentCycle: false,
            lastCycleAt: null,
            lastCycleResult: null,
            consecutiveFailures: 0,
            totalCycles: 0,
            nextCycleAt: null,
            intervalMinutes: 30,
        }),
        ...overrides,
    };
}

function createMockAdapter(overrides?: Record<string, unknown>) {
    return {
        name: "file",
        healthCheck: vi.fn().mockResolvedValue({ ok: true, message: "incoming dir exists" }),
        scrape: vi.fn(),
        ...overrides,
    };
}

function createTestApp(overrides?: Record<string, unknown>) {
    const db = createMockDb(overrides?.db as Record<string, unknown>);
    const scheduler = overrides?.scheduler ?? createMockScheduler();
    const adapter = overrides?.adapter ?? createMockAdapter();
    const ollamaHealthCheck = overrides && "ollamaHealthCheck" in overrides
        ? overrides.ollamaHealthCheck as RouteDependencies["ollamaHealthCheck"]
        : vi.fn().mockResolvedValue({ ok: true, version: "0.1.0", models: ["llama3"] });
    const audit = { log: vi.fn() };

    const routeDeps: RouteDependencies = {
        db: db as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        scheduler: scheduler as unknown as RouteDependencies["scheduler"],
        adapter: adapter as unknown as RouteDependencies["adapter"],
        ollamaHealthCheck,
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: db as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/system", systemRouter(routeDeps));
        },
    };
    return { app: createApp(deps), db, scheduler, audit };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("System Routes", () => {
    it("#1: GET /system/status returns all sections", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/system/status");
        expect(res.status).toBe(200);
        expect(res.body.data.ollama).toBeDefined();
        expect(res.body.data.database).toBeDefined();
        expect(res.body.data.scheduler).toBeDefined();
        expect(res.body.data.scraper).toBeDefined();
        expect(res.body.data.pipeline).toBeDefined();
    });

    it("#2: ollama.ok=false when health check throws", async () => {
        const { app } = createTestApp({
            ollamaHealthCheck: vi.fn().mockRejectedValue(new Error("Connection refused")),
        });
        const res = await authGet(app, "/api/v1/system/status");
        expect(res.status).toBe(200);
        expect(res.body.data.ollama.ok).toBe(false);
        expect(res.body.data.ollama.error).toBe("Connection refused");
        expect(res.body.data.database.ok).toBe(true);
    });

    it("#3: ollama.ok=false when health check not provided", async () => {
        const { app } = createTestApp({ ollamaHealthCheck: undefined });
        const res = await authGet(app, "/api/v1/system/status");
        expect(res.body.data.ollama.ok).toBe(false);
    });

    it("#4: scraper health from adapter", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/system/status");
        expect(res.body.data.scraper.adapter).toBe("file");
        expect(res.body.data.scraper.ok).toBe(true);
    });

    it("#5: database stats populated", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/system/status");
        expect(res.body.data.database.ok).toBe(true);
        expect(res.body.data.database.postCount).toBe(100);
        expect(res.body.data.database.feedbackCount).toBe(5);
    });

    it("#6: GET /system/cycles returns cycle entries", async () => {
        const db = createMockDb({
            getCycleHistory: vi.fn().mockReturnValue([
                { cycleId: "c1", totalScraped: 50, finalShown: 10, createdAt: "2026-02-28T10:00:00Z" },
            ]),
        });
        const { app } = createTestApp({ db });
        const res = await authGet(app, "/api/v1/system/cycles");
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0].cycleId).toBe("c1");
    });

    it("#7: GET /system/cycles with limit", async () => {
        const db = createMockDb();
        const { app } = createTestApp({ db });
        await authGet(app, "/api/v1/system/cycles?limit=5");
        expect(db.getCycleHistory).toHaveBeenCalledWith(5);
    });

    it("#8: GET /system/cycles empty → 200 with empty array", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/system/cycles");
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([]);
    });

    it("#9: GET /system/anomalies filters by anomaly_detected", async () => {
        const db = createMockDb();
        const { app } = createTestApp({ db });
        await authGet(app, "/api/v1/system/anomalies");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ actions: ["anomaly_detected"] }),
        );
    });

    it("#10: GET /system/anomalies empty → 200 with empty array", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/system/anomalies");
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([]);
    });

    it("#11: system routes require auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/api/v1/system/status");
        expect(res.status).toBe(401);
    });
});
