// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — Auth Middleware Tests (8 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/server/app.js";
import type { AppDependencies } from "../../src/server/types.js";

const TEST_TOKEN = "test-secret-token-12345";

function createTestApp(overrides?: Partial<AppDependencies>) {
    const deps: AppDependencies = {
        config: {
            port: 3000,
            host: "127.0.0.1",
            api_token: TEST_TOKEN,
            cors_origins: [],
        },
        audit: { log: vi.fn() } as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        ...overrides,
    };
    return { app: createApp(deps), deps };
}

describe("Auth Middleware", () => {
    it("#1: rejects request without auth header", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/api/v1/anything");
        expect(res.status).toBe(401);
        expect(res.body.error).toBe("UNAUTHORIZED");
    });

    it("#2: rejects request with wrong prefix (Basic)", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/anything")
            .set("Authorization", "Basic dXNlcjpwYXNz");
        expect(res.status).toBe(401);
        expect(res.body.error).toBe("UNAUTHORIZED");
    });

    it("#3: rejects request with invalid token", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/anything")
            .set("Authorization", "Bearer wrong_token");
        expect(res.status).toBe(401);
    });

    it("#4: allows request with valid token", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/anything")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        // 404 is expected (no routes mounted), but NOT 401
        expect(res.status).toBe(404);
    });

    it("#5: /health bypasses auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
    });

    it("#6: rejects empty token (Bearer with no value)", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/anything")
            .set("Authorization", "Bearer ");
        expect(res.status).toBe(401);
    });

    it("#7: logs auth failure to audit", async () => {
        const { app, deps } = createTestApp();
        await request(app)
            .get("/api/v1/anything")
            .set("Authorization", "Bearer wrong");
        expect(deps.audit.log).toHaveBeenCalledWith(
            "system",
            "api_auth_failure",
            expect.any(String),
            expect.objectContaining({ reason: "invalid_token" }),
        );
    });

    it("#8: handles different-length tokens without crash (timingSafeEqual)", async () => {
        const { app } = createTestApp();
        // Very short token — length mismatch should NOT crash
        const res = await request(app)
            .get("/api/v1/test")
            .set("Authorization", "Bearer x");
        expect(res.status).toBe(401);
    });
});
