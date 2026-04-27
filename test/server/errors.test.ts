// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — ApiError + Error Handler Tests (8 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { ApiError } from "../../src/server/errors.js";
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

describe("ApiError", () => {
    it("#21: badRequest creates 400 VALIDATION_ERROR", () => {
        const err = ApiError.badRequest("bad input", { field: "name" });
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.message).toBe("bad input");
        expect(err.details).toEqual({ field: "name" });
    });

    it("#22: notFound creates 404 NOT_FOUND", () => {
        const err = ApiError.notFound("missing");
        expect(err.statusCode).toBe(404);
        expect(err.code).toBe("NOT_FOUND");
    });

    it("#23: unauthorized creates 401 UNAUTHORIZED", () => {
        const err = ApiError.unauthorized();
        expect(err.statusCode).toBe(401);
        expect(err.code).toBe("UNAUTHORIZED");
    });

    it("#24: conflict creates 409 CONFLICT", () => {
        const err = ApiError.conflict("duplicate");
        expect(err.statusCode).toBe(409);
        expect(err.code).toBe("CONFLICT");
    });

    it("#25: internal creates 500 INTERNAL", () => {
        const err = ApiError.internal();
        expect(err.statusCode).toBe(500);
        expect(err.code).toBe("INTERNAL");
    });

    it("#26: toJSON returns correct structure, excludes undefined details", () => {
        const withDetails = ApiError.badRequest("msg", { x: 1 });
        expect(withDetails.toJSON()).toEqual({
            error: "VALIDATION_ERROR",
            message: "msg",
            details: { x: 1 },
        });

        const withoutDetails = ApiError.notFound("nope");
        const json = withoutDetails.toJSON();
        expect(json).toEqual({ error: "NOT_FOUND", message: "nope" });
        expect("details" in json).toBe(false);
    });
});

describe("Error Handler", () => {
    it("#27: handles ApiError thrown in route", async () => {
        const { app } = createTestApp({
            registerRoutes: (expressApp) => {
                expressApp.get("/api/v1/error-test", (_req, _res) => {
                    throw ApiError.notFound("Thing not found");
                });
            },
        });
        const res = await request(app)
            .get("/api/v1/error-test")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
        expect(res.body.message).toBe("Thing not found");
    });

    it("#28: handles unknown error → 500 INTERNAL, no stack leak", async () => {
        const { app } = createTestApp({
            registerRoutes: (expressApp) => {
                expressApp.get("/api/v1/crash", (_req, _res) => {
                    throw new Error("secret internal details");
                });
            },
        });
        const res = await request(app)
            .get("/api/v1/crash")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        expect(res.status).toBe(500);
        expect(res.body.error).toBe("INTERNAL");
        expect(res.body.message).toBe("Internal server error");
        // No stack trace leaked
        expect(res.body.stack).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("secret internal details");
    });
});
