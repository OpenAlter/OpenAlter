// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — POST /api/v1/config/restart docker-prod branch.
 *
 * We mock runtime_mode to return `docker-prod` so the handler takes the
 * happy path: audit row + setShuttingDown + scheduled SIGTERM.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";

vi.mock("../../../src/server/runtime_mode.js", () => ({
    detectRuntimeMode: vi.fn(() => ({ kind: "docker-prod", canRestart: true })),
}));

import { createApp, setShuttingDown, getShuttingDown } from "../../../src/server/app.js";
import { configRouter } from "../../../src/server/routes/config.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import type { ConfigManager } from "../../../src/config/manager.js";
import { DEFAULT_OPERATOR_CONFIG } from "../../../src/config/defaults.js";

const ADMIN_TOKEN = "test-admin-restart-token";

function createTestApp(): { app: Express; audit: { log: ReturnType<typeof vi.fn> } } {
    const audit = { log: vi.fn() };
    const configManager = {
        getOperatorConfig: vi.fn(() => structuredClone(DEFAULT_OPERATOR_CONFIG)),
        update: vi.fn(),
        reload: vi.fn(),
    };
    const routeDeps: RouteDependencies = {
        db: {} as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        configManager: configManager as unknown as ConfigManager,
    };
    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: ADMIN_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/config", requireScope("admin"), configRouter(routeDeps));
        },
    };
    return { app: createApp(deps), audit };
}

describe("POST /api/v1/config/restart (docker-prod)", () => {
    let killSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.useFakeTimers();
        killSpy = vi
            .spyOn(process, "kill")
            .mockImplementation(() => true as unknown as ReturnType<typeof process.kill>);
    });

    afterEach(() => {
        vi.useRealTimers();
        killSpy.mockRestore();
        setShuttingDown(false);
    });

    it("responds 200, flags shutdown, schedules SIGTERM after 500ms, writes audit row", async () => {
        const { app, audit } = createTestApp();
        const res = await request(app)
            .post("/api/v1/config/restart")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true });
        expect(getShuttingDown()).toBe(true);

        // Audit written synchronously before response.
        const restartCalls = audit.log.mock.calls.filter((c: unknown[]) => c[1] === "server.restart");
        expect(restartCalls).toHaveLength(1);
        expect(restartCalls[0][0]).toBe("operator");
        expect(restartCalls[0][2]).toBe("/api/v1/config/restart");

        // SIGTERM has not fired yet (within 500ms window).
        expect(killSpy).not.toHaveBeenCalled();

        // Advance past the 500ms buffer → SIGTERM sent.
        await vi.advanceTimersByTimeAsync(600);
        expect(killSpy).toHaveBeenCalledWith(process.pid, "SIGTERM");
    });
});
