// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 5 — Scheduler Route Tests (9 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { schedulerRouter } from "../../../src/server/routes/scheduler_routes.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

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

function createTestApp(schedulerOverrides?: Record<string, unknown>) {
    const scheduler = createMockScheduler(schedulerOverrides);
    const audit = { log: vi.fn() };
    const db = {} as unknown as RouteDependencies["db"];

    const routeDeps: RouteDependencies = {
        db,
        audit: audit as unknown as RouteDependencies["audit"],
        scheduler: scheduler as unknown as RouteDependencies["scheduler"],
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: db as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/scheduler", schedulerRouter(routeDeps));
        },
    };
    return { app: createApp(deps), scheduler };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

function authPost(app: ReturnType<typeof createApp>, path: string) {
    return request(app).post(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("Scheduler Routes", () => {
    it("#12: GET /scheduler/status returns status", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/scheduler/status");
        expect(res.status).toBe(200);
        expect(res.body.data.state).toBe("idle");
    });

    it("#13: POST /scheduler/start success", async () => {
        const { app, scheduler } = createTestApp();
        const res = await authPost(app, "/api/v1/scheduler/start");
        expect(res.status).toBe(200);
        expect(res.body.data.action).toBe("started");
        expect(scheduler.start).toHaveBeenCalled();
    });

    it("#14: POST /scheduler/start already running → 409", async () => {
        const { app } = createTestApp({
            start: vi.fn().mockRejectedValue(new Error("Scheduler already running")),
        });
        const res = await authPost(app, "/api/v1/scheduler/start");
        expect(res.status).toBe(409);
        expect(res.body.error).toBe("CONFLICT");
    });

    it("#15: POST /scheduler/stop success", async () => {
        const { app, scheduler } = createTestApp();
        const res = await authPost(app, "/api/v1/scheduler/stop");
        expect(res.status).toBe(200);
        expect(res.body.data.action).toBe("stopped");
        expect(scheduler.stop).toHaveBeenCalled();
    });

    it("#16: POST /scheduler/trigger success", async () => {
        const { app, scheduler } = createTestApp();
        const res = await authPost(app, "/api/v1/scheduler/trigger");
        expect(res.status).toBe(200);
        expect(res.body.data.action).toBe("triggered");
        expect(res.body.data.result.success).toBe(true);
        expect(scheduler.trigger).toHaveBeenCalled();
    });

    it("#17: POST /scheduler/trigger cycle in progress → 409", async () => {
        const { app } = createTestApp({
            trigger: vi.fn().mockRejectedValue(new Error("Cycle already in progress")),
        });
        const res = await authPost(app, "/api/v1/scheduler/trigger");
        expect(res.status).toBe(409);
    });

    it("#18: POST /scheduler/pause success", async () => {
        const { app, scheduler } = createTestApp();
        const res = await authPost(app, "/api/v1/scheduler/pause");
        expect(res.status).toBe(200);
        expect(res.body.data.action).toBe("paused");
        expect(scheduler.pause).toHaveBeenCalled();
    });

    it("#19: POST /scheduler/resume success", async () => {
        const { app, scheduler } = createTestApp();
        const res = await authPost(app, "/api/v1/scheduler/resume");
        expect(res.status).toBe(200);
        expect(res.body.data.action).toBe("resumed");
        expect(scheduler.resume).toHaveBeenCalled();
    });

    it("#20: scheduler routes require auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).post("/api/v1/scheduler/start");
        expect(res.status).toBe(401);
    });
});
