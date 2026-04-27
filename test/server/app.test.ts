// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — App Integration Tests (12 tests)
 * Uses supertest for HTTP-level testing.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { createApp, setShuttingDown } from "../../src/server/app.js";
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

describe("App Integration", () => {
    it("#9: GET /health returns 200 with status and timestamp", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
        expect(res.body.timestamp).toBeDefined();
        expect(res.body).toHaveProperty("uptime");
        expect(res.body).toHaveProperty("version");
    });

    it("#10: GET /health requires no auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
    });

    it("#11: authenticated request passes auth", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/anything")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        // Passes auth → hits 404 catch-all (no routes mounted)
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });

    it("#12: unknown route → 404 with NOT_FOUND", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/api/v1/nonexistent")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });

    it("#13: invalid JSON body → 400 VALIDATION_ERROR", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .post("/api/v1/test")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("Content-Type", "application/json")
            .send("{invalid json");
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    it("#14: body exceeding 1MB → 413 PAYLOAD_TOO_LARGE", async () => {
        const { app } = createTestApp();
        const largeBody = JSON.stringify({ data: "x".repeat(2 * 1024 * 1024) });
        const res = await request(app)
            .post("/api/v1/test")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("Content-Type", "application/json")
            .send(largeBody);
        expect(res.status).toBe(413);
    });

    it("#15: CORS headers present when cors_origins set", async () => {
        const { app } = createTestApp({
            config: {
                port: 3000,
                host: "127.0.0.1",
                api_token: TEST_TOKEN,
                cors_origins: ["http://localhost:5173"],
            },
        });
        const res = await request(app)
            .get("/health")
            .set("Origin", "http://localhost:5173");
        expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    });

    it("#16: no CORS headers when cors_origins empty", async () => {
        const { app } = createTestApp();
        const res = await request(app)
            .get("/health")
            .set("Origin", "http://evil.com");
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("#17: Helmet security headers present", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/health");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("#18: POST request → audit api_request logged", async () => {
        const { app, deps } = createTestApp();
        await request(app)
            .post("/api/v1/test")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("Content-Type", "application/json")
            .send("{}");
        expect(deps.audit.log).toHaveBeenCalledWith(
            "system",
            "api_request",
            expect.any(String),
            expect.objectContaining({ method: "POST" }),
        );
    });

    it("#19: GET request → api_request NOT logged", async () => {
        const { app, deps } = createTestApp();
        await request(app)
            .get("/api/v1/test")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        const apiRequestCalls = (deps.audit.log as ReturnType<typeof vi.fn>).mock.calls
            .filter((c: unknown[]) => c[1] === "api_request");
        expect(apiRequestCalls).toHaveLength(0);
    });

    it("#20: registerRoutes callback mounts routes", async () => {
        const { app } = createTestApp({
            registerRoutes: (expressApp) => {
                expressApp.get("/api/v1/test-route", (_req, res) => {
                    res.json({ message: "hello" });
                });
            },
        });
        const res = await request(app)
            .get("/api/v1/test-route")
            .set("Authorization", `Bearer ${TEST_TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.body.message).toBe("hello");
    });
});

describe("App Integration — /health shutdown flag", () => {
    afterEach(() => setShuttingDown(false));

    it("isShuttingDown=true → /health returns 503 with status=shutting_down", async () => {
        const { app } = createTestApp();
        setShuttingDown(true);
        const res = await request(app).get("/health");
        expect(res.status).toBe(503);
        expect(res.body.status).toBe("shutting_down");
    });

    it("isShuttingDown=false → /health returns 200 as before", async () => {
        const { app } = createTestApp();
        setShuttingDown(false);
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
    });
});
