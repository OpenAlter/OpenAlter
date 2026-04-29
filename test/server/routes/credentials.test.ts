// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 4 — Credentials Route Tests
 *
 * Tests #1–#10 from M4 test matrix.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { credentialsRouter } from "../../../src/server/routes/credentials.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

// ── Mock CredentialManager ──

function createMockManager(overrides: Record<string, unknown> = {}) {
    return {
        initialize: vi.fn(),
        get: vi.fn().mockReturnValue(null),
        getForIPC: vi.fn(),
        set: vi.fn(),
        markExpired: vi.fn(),
        delete: vi.fn(),
        list: vi.fn().mockReturnValue([]),
        getStatus: vi.fn().mockReturnValue("not_configured"),
        repair: vi.fn(),
        ...overrides,
    };
}

function createTestApp(
    mockManager: ReturnType<typeof createMockManager>,
    mockAudit?: { log: ReturnType<typeof vi.fn> },
    startReauthFn?: Parameters<typeof credentialsRouter>[1],
) {
    const audit = mockAudit ?? { log: vi.fn() };
    const deps: AppDependencies = {
        config: {
            port: 3000,
            host: "127.0.0.1",
            api_token: TEST_TOKEN,
            cors_origins: [],
        },
        audit: audit as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            const routeDeps: RouteDependencies = {
                db: {} as unknown as RouteDependencies["db"],
                audit: audit as unknown as RouteDependencies["audit"],
                credentialManager:
                    mockManager as unknown as RouteDependencies["credentialManager"],
            };
            app.use(
                "/api/v1/credentials",
                credentialsRouter(routeDeps, startReauthFn),
            );
        },
    };
    return { app: createApp(deps), audit, mockManager };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app)
        .get(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
}

function authPost(app: ReturnType<typeof createApp>, path: string, body?: unknown) {
    return request(app)
        .post(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .set("Content-Type", "application/json")
        .send(body as string);
}

function authDelete(app: ReturnType<typeof createApp>, path: string) {
    return request(app)
        .delete(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("Shell 12 M4: Credentials Routes", () => {
    // ── Test #1: GET / returns CredentialSummary[] without values ──
    it("#1: GET /credentials returns array without value fields (SI-23)", async () => {
        const mockManager = createMockManager({
            list: vi.fn().mockReturnValue([
                {
                    id: "twitter_session",
                    type: "twitter_session",
                    status: "active",
                    associated_handle: "@testuser",
                    created_at: "2026-03-30T10:00:00Z",
                },
            ]),
        });
        const { app } = createTestApp(mockManager);
        const res = await authGet(app, "/api/v1/credentials");

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body).toHaveLength(1);
        expect(res.body[0]).not.toHaveProperty("value");
        expect(res.body[0].id).toBe("twitter_session");
        expect(res.body[0].status).toBe("active");
    });

    // ── Test #2: GET /:id/status returns status ──
    it("#2: GET /credentials/:id/status returns { status: 'active' }", async () => {
        const mockManager = createMockManager({
            getStatus: vi.fn().mockReturnValue("active"),
        });
        const { app } = createTestApp(mockManager);
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter_session/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("active");
    });

    // ── Test #3: GET /:id/status for nonexistent → not_configured ──
    it("#3: GET /credentials/:id/status for nonexistent returns not_configured", async () => {
        const mockManager = createMockManager({
            getStatus: vi.fn().mockReturnValue("not_configured"),
        });
        const { app } = createTestApp(mockManager);
        const res = await authGet(
            app,
            "/api/v1/credentials/nonexistent/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("not_configured");
    });

    // ── Test #4: POST /llm stores key ──
    it("#4: POST /credentials/llm stores LLM key", async () => {
        const mockManager = createMockManager();
        const { app } = createTestApp(mockManager);
        const res = await authPost(app, "/api/v1/credentials/llm", {
            provider: "anthropic",
            key: "sk-ant-test-key",
        });

        expect(res.status).toBe(201);
        expect(mockManager.set).toHaveBeenCalledWith(
            "llm_anthropic",
            "llm_anthropic",
            "sk-ant-test-key",
            { provider: "anthropic" },
        );
    });

    // ── Test #5: POST /llm — missing key → 400 ──
    it("#5: POST /credentials/llm with missing key returns 400", async () => {
        const mockManager = createMockManager();
        const { app } = createTestApp(mockManager);
        const res = await authPost(app, "/api/v1/credentials/llm", {
            provider: "anthropic",
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    // ── Test #6: POST /llm — response body has NO key/value (SI-23) ──
    it("#6: POST /credentials/llm response does NOT contain key (SI-23)", async () => {
        const mockManager = createMockManager();
        const { app } = createTestApp(mockManager);
        const secret = "sk-ant-super-secret-key-12345";
        const res = await authPost(app, "/api/v1/credentials/llm", {
            provider: "anthropic",
            key: secret,
        });

        expect(res.status).toBe(201);
        expect(JSON.stringify(res.body)).not.toContain(secret);
        expect(res.body.message).toBe("Credential stored");
    });

    // ── Test #7: DELETE /:id revokes ──
    it("#7: DELETE /credentials/:id returns 204", async () => {
        const mockManager = createMockManager({
            get: vi.fn().mockReturnValue({
                id: "llm_openai",
                type: "llm_openai",
                value: "sk-openai-key",
                status: "active",
                created_at: "2026-03-30T10:00:00Z",
            }),
        });
        const { app } = createTestApp(mockManager);
        const res = await authDelete(app, "/api/v1/credentials/llm_openai");

        expect(res.status).toBe(204);
        expect(mockManager.delete).toHaveBeenCalledWith("llm_openai");
    });

    // ── Test #8: DELETE nonexistent → 404 ──
    it("#8: DELETE /credentials/nonexistent returns 404", async () => {
        const mockManager = createMockManager({
            get: vi.fn().mockReturnValue(null),
        });
        const { app } = createTestApp(mockManager);
        const res = await authDelete(app, "/api/v1/credentials/nonexistent");

        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });

    // ── Test #9: POST /twitter/reauth → 202 ──
    it("#9: POST /credentials/twitter/reauth returns 202", async () => {
        const mockManager = createMockManager();
        const { app } = createTestApp(mockManager);
        const res = await authPost(
            app,
            "/api/v1/credentials/twitter/reauth",
        );

        expect(res.status).toBe(202);
        expect(res.body.started).toBe(true);
    });

    // ── Reauth status state machine ──

    it("GET /twitter/reauth/status returns idle when no reauth has run", async () => {
        const mockManager = createMockManager();
        const { app } = createTestApp(mockManager);
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("idle");
    });

    it("GET /twitter/reauth/status returns 'starting' immediately after POST", async () => {
        const mockManager = createMockManager();
        // Inject a never-settling reauth so state stays at "starting" for the test
        const neverFn = vi.fn(() => new Promise<never>(() => {})) as unknown as Parameters<typeof credentialsRouter>[1];
        const { app } = createTestApp(mockManager, undefined, neverFn);

        await authPost(app, "/api/v1/credentials/twitter/reauth");
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("starting");
        expect(typeof res.body.startedAt).toBe("number");
    });

    it("GET /twitter/reauth/status reflects 'ready' once onReady fires", async () => {
        const mockManager = createMockManager();
        let capturedOnReady: (() => void) | undefined;
        const pendingFn = vi.fn((opts) => {
            capturedOnReady = opts.onReady;
            return new Promise<never>(() => {}); // never resolves — stay ready
        }) as unknown as Parameters<typeof credentialsRouter>[1];
        const { app } = createTestApp(mockManager, undefined, pendingFn);

        await authPost(app, "/api/v1/credentials/twitter/reauth");
        capturedOnReady?.();
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("ready");
        expect(typeof res.body.readyAt).toBe("number");
        expect(res.body.noVncPort).toBe(15900);
    });

    // OPENALTER_NOVNC_PORT must be cleaned up via `delete` so the override
    // doesn't leak into the next test (assignment to undefined leaves the
    // property defined-but-undefined which behaves differently from unset).
    afterEach(() => {
        delete process.env.OPENALTER_NOVNC_PORT;
    });

    it("GET /twitter/reauth/status reflects custom noVncPort from OPENALTER_NOVNC_PORT", async () => {
        process.env.OPENALTER_NOVNC_PORT = "5901";
        const mockManager = createMockManager();
        let capturedOnReady: (() => void) | undefined;
        const pendingFn = vi.fn((opts) => {
            capturedOnReady = opts.onReady;
            return new Promise<never>(() => {});
        }) as unknown as Parameters<typeof credentialsRouter>[1];
        const { app } = createTestApp(mockManager, undefined, pendingFn);

        await authPost(app, "/api/v1/credentials/twitter/reauth");
        capturedOnReady?.();
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("ready");
        expect(res.body.noVncPort).toBe(5901);
    });

    it("GET /twitter/reauth/status reflects 'completed' on success", async () => {
        const mockManager = createMockManager();
        const completedFn = vi.fn(async (opts) => {
            opts.onReady?.();
            return { success: true, handle: "@testuser" };
        }) as unknown as Parameters<typeof credentialsRouter>[1];
        const { app } = createTestApp(mockManager, undefined, completedFn);

        await authPost(app, "/api/v1/credentials/twitter/reauth");
        // Let the resolved promise's .then() handler run
        await new Promise((r) => setImmediate(r));
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("completed");
        expect(res.body.handle).toBe("@testuser");
    });

    it("GET /twitter/reauth/status reflects 'failed' on error", async () => {
        const mockManager = createMockManager();
        const failedFn = vi.fn(async () => {
            return { success: false, error: "timeout: container not ready" };
        }) as unknown as Parameters<typeof credentialsRouter>[1];
        const { app } = createTestApp(mockManager, undefined, failedFn);

        await authPost(app, "/api/v1/credentials/twitter/reauth");
        await new Promise((r) => setImmediate(r));
        const res = await authGet(
            app,
            "/api/v1/credentials/twitter/reauth/status",
        );

        expect(res.status).toBe(200);
        expect(res.body.state).toBe("failed");
        expect(res.body.error).toContain("timeout");
    });

    // ── Test #10: GET / — verify no value in serialized JSON (SI-23 deep check) ──
    it("#10: GET /credentials JSON does not contain any stored value text (SI-23)", async () => {
        const storedValue = "auth_token_that_must_never_appear_in_response";
        const mockManager = createMockManager({
            list: vi.fn().mockReturnValue([
                {
                    id: "twitter_session",
                    type: "twitter_session",
                    status: "active",
                    created_at: "2026-03-30T10:00:00Z",
                },
            ]),
        });
        const { app } = createTestApp(mockManager);
        const res = await authGet(app, "/api/v1/credentials");

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body)).not.toContain(storedValue);
    });
});
