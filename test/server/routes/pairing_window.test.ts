// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — GET /api/v1/mobile/pairing-window/status
 *
 * Uses a stub PairingWindow so the router runs without touching the DB.
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../../../src/server/app.js";
import { pairingWindowRouter } from "../../../src/server/routes/pairing_window.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import type { PairingWindowState } from "../../../src/server/pairing_window.js";

const ADMIN_TOKEN = "test-admin-pw-token";

function createTestApp(snapshot: Readonly<PairingWindowState> | null): Express {
    const audit = { log: vi.fn() };
    const pairingWindow = {
        snapshot: () => snapshot,
        close: vi.fn(),
    };
    const routeDeps: RouteDependencies = {
        db: {} as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        mobile: {
            deviceRepo: {} as unknown as RouteDependencies["mobile"] extends infer T ? T : never,
            pairingWindow: pairingWindow as unknown as RouteDependencies["mobile"] extends infer T
                ? T
                : never,
            config: {} as RouteDependencies["mobile"] extends { config: infer C } ? C : never,
        } as RouteDependencies["mobile"],
    };
    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: ADMIN_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use(
                "/api/v1/mobile/pairing-window",
                requireScope("admin"),
                pairingWindowRouter(routeDeps),
            );
        },
    };
    return createApp(deps);
}

describe("GET /api/v1/mobile/pairing-window/status", () => {
    it("returns { active: false } when no window is open", async () => {
        const app = createTestApp(null);
        const res = await request(app)
            .get("/api/v1/mobile/pairing-window/status")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ active: false });
    });

    it("returns active snapshot without leaking the code", async () => {
        const expiresAt = Date.now() + 5 * 60_000;
        const app = createTestApp({
            mode: "new",
            code: "123456",
            attemptsRemaining: 5,
            opensAt: Date.now(),
            expiresAt,
            ttlDays: 90,
            deviceName: "iPhone",
        });
        const res = await request(app)
            .get("/api/v1/mobile/pairing-window/status")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            active: true,
            mode: "new",
            attemptsRemaining: 5,
        });
        expect(res.body.expiresAt).toBe(new Date(expiresAt).toISOString());
        expect(res.body).not.toHaveProperty("code");
    });

    it("401 without auth", async () => {
        const app = createTestApp(null);
        const res = await request(app).get("/api/v1/mobile/pairing-window/status");
        expect(res.status).toBe(401);
    });
});
