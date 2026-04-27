// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 M4 — Rate Limiting + Health Enhancement Tests
 *
 * Covers:
 * #1: 429 returned when API rate limit exceeded (100 req/15min)
 * #2: /health not subject to rate limiting
 * #3: Credential endpoints have stricter limit (10 req/1min)
 * #4: Different IPs tracked separately
 * #5: GET /health returns status, version, uptime, timestamp
 * #6: GET /health returns 200 without auth token
 * #7: uptime is a non-negative integer
 * #8: Rate limit headers present on /api/v1/ responses
 */
import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/server/app.js";
import type { AppDependencies } from "../../src/server/types.js";

const TEST_TOKEN = "test-token-rate-limit";

// ── Helper: create test app with minimal deps ────────────

function createTestApp(): ReturnType<typeof createApp> {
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
        registerRoutes: (app) => {
            // Simple test route for /api/v1/ rate limit verification
            app.get("/api/v1/test-endpoint", (_req, res) => {
                res.json({ data: "ok" });
            });
            // Credential test route
            app.get("/api/v1/credentials/test", (_req, res) => {
                res.json({ data: "cred-ok" });
            });
        },
    };
    return createApp(deps);
}

// ═══════════════════════════════════════════════════════════════
// Health Enhancement Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 15 M4: GET /health", () => {
    const app = createTestApp();

    // Test #5: Returns all required fields
    it("#5: returns status, version, uptime, timestamp", async () => {
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty("status", "ok");
        expect(res.body).toHaveProperty("version");
        expect(res.body).toHaveProperty("uptime");
        expect(res.body).toHaveProperty("timestamp");
    });

    // Test #6: No auth required
    it("#6: returns 200 without auth token", async () => {
        const res = await request(app).get("/health");
        // No Authorization header sent
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
    });

    // Test #7: uptime is a non-negative integer
    it("#7: uptime is a non-negative integer", async () => {
        const res = await request(app).get("/health");
        expect(typeof res.body.uptime).toBe("number");
        expect(res.body.uptime).toBeGreaterThanOrEqual(0);
        // Math.floor ensures integer
        expect(Number.isInteger(res.body.uptime)).toBe(true);
    });

    // Test: version falls back to 'unknown' when not run via npm
    it("version defaults to 'unknown' outside npm context", async () => {
        const res = await request(app).get("/health");
        // In test environment, npm_package_version is typically not set
        expect(typeof res.body.version).toBe("string");
    });
});

// ═══════════════════════════════════════════════════════════════
// Rate Limiting Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 15 M4: Rate Limiting", () => {
    // Test #2: /health not subject to rate limiting
    it("#2: /health has no RateLimit headers", async () => {
        const app = createTestApp();
        const res = await request(app).get("/health");
        expect(res.status).toBe(200);
        // /health is registered before rate limiters → no rate limit headers
        expect(res.headers["ratelimit-limit"]).toBeUndefined();
    });

    // Test #8: Rate limit headers present on /api/v1/ responses
    it("#8: RateLimit headers present on authenticated API responses", async () => {
        const app = createTestApp();
        const res = await request(app)
            .get("/api/v1/test-endpoint")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("X-Forwarded-For", "10.0.0.1");
        expect(res.status).toBe(200);
        // express-rate-limit v7 with standardHeaders: "draft-7" sets these headers
        expect(res.headers["ratelimit-limit"]).toBeDefined();
        expect(res.headers["ratelimit-remaining"]).toBeDefined();
    });

    // Test #1: 429 returned when limit exceeded
    it("#1: returns 429 when API rate limit exceeded", async () => {
        const app = createTestApp();
        const agent = request(app);

        // Exhaust the rate limit (2000 requests/15min from same IP).
        // Limit was raised 100 → 2000 in src/server/app.ts to accommodate
        // dashboard polling; see issue #<TBD>.
        const promises: Promise<unknown>[] = [];
        for (let i = 0; i < 2001; i++) {
            promises.push(
                agent
                    .get("/api/v1/test-endpoint")
                    .set("Authorization", `Bearer ${TEST_TOKEN}`)
                    .set("X-Forwarded-For", "192.168.99.1"),
            );
        }
        const responses = await Promise.all(promises);

        // At least one response should be 429
        const has429 = responses.some(
            (r: unknown) => (r as { status: number }).status === 429,
        );
        expect(has429).toBe(true);

        // Verify the 429 response has the correct error message
        const blocked = responses.find(
            (r: unknown) => (r as { status: number }).status === 429,
        ) as { body: { error: string } };
        expect(blocked.body.error).toContain("Too many requests");
    });

    // Test #3: Credential endpoints have stricter limit (10/1min vs 100/15min)
    it("#3: credential endpoints hit 429 after 10 requests (stricter limit)", async () => {
        const app = createTestApp();
        const agent = request(app);
        const ip = "10.99.0.1";

        // Fire 11 requests to credential endpoint (limit: 10/min)
        const promises: Promise<unknown>[] = [];
        for (let i = 0; i < 11; i++) {
            promises.push(
                agent
                    .get("/api/v1/credentials/test")
                    .set("Authorization", `Bearer ${TEST_TOKEN}`)
                    .set("X-Forwarded-For", ip),
            );
        }
        const responses = await Promise.all(promises);

        // At least one should be 429 (the 11th request exceeds 10/min)
        const has429 = responses.some(
            (r: unknown) => (r as { status: number }).status === 429,
        );
        expect(has429).toBe(true);

        // Verify the error message is the credential-specific one
        const blocked = responses.find(
            (r: unknown) => (r as { status: number }).status === 429,
        ) as { body: { error: string } };
        expect(blocked.body.error).toContain("Too many authentication attempts");
    });

    // Test #4: Different IPs tracked separately
    it("#4: different IPs have separate rate limit counters", async () => {
        const app = createTestApp();
        const agent = request(app);

        // IP A: make some requests
        const resA = await agent
            .get("/api/v1/test-endpoint")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("X-Forwarded-For", "10.1.0.1");

        // IP B: make some requests (should have full quota)
        const resB = await agent
            .get("/api/v1/test-endpoint")
            .set("Authorization", `Bearer ${TEST_TOKEN}`)
            .set("X-Forwarded-For", "10.2.0.1");

        // Both should succeed and have independent remaining counts
        expect(resA.status).toBe(200);
        expect(resB.status).toBe(200);

        const remainingA = parseInt(resA.headers["ratelimit-remaining"] ?? "-1");
        const remainingB = parseInt(resB.headers["ratelimit-remaining"] ?? "-1");

        // Both should have nearly full quota (1999 remaining after 1 request).
        // Limiter was raised 100 → 2000 in src/server/app.ts to accommodate
        // dashboard multi-hook polling (5-60s intervals × several panels).
        // See issue #<TBD> for investigation of whether polling can be reduced.
        expect(remainingA).toBe(1999);
        expect(remainingB).toBe(1999);
    });
});
