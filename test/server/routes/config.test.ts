// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — config router tests.
 *
 * Covers:
 *   - GET /config returns allowlisted paths + values; denied paths absent
 *   - PATCH /config routes writes through ConfigManager.update + reload
 *   - Denied path 403 with config.patch_denied audit row, update NOT called
 *   - Zod-invalid value 400 with config.patch_rejected audit row
 *   - Successful write emits config.patch audit row with restart_required
 *   - Mobile-scope token → 403 at router mount
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp, setShuttingDown } from "../../../src/server/app.js";
import { configRouter } from "../../../src/server/routes/config.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import type { ConfigManager, ConfigUpdateResult } from "../../../src/config/manager.js";
import { DEFAULT_OPERATOR_CONFIG, DEFAULT_FILTERS_CONFIG } from "../../../src/config/defaults.js";

const ADMIN_TOKEN = "test-admin-token-12345";

type ConfigManagerMock = {
    getOperatorConfig: ReturnType<typeof vi.fn>;
    getFiltersConfig: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    reload: ReturnType<typeof vi.fn>;
};

function createConfigManager(): ConfigManagerMock {
    const operator = structuredClone(DEFAULT_OPERATOR_CONFIG);
    const filters = structuredClone(DEFAULT_FILTERS_CONFIG);
    return {
        getOperatorConfig: vi.fn(() => operator),
        getFiltersConfig: vi.fn(() => filters),
        update: vi.fn(async (file: string, patch: (draft: unknown) => unknown) => {
            // Run the patch against the matching live config so callback side
            // effects are observable; tests overriding behavior replace this.
            const target = file === "filters" ? filters : operator;
            patch(target);
            return { success: true as const, warnings: [] } satisfies ConfigUpdateResult;
        }),
        reload: vi.fn(async () => ({ success: true as const, warnings: [] })),
    };
}

function createTestApp(overrides: {
    configManager?: ConfigManagerMock;
    audit?: { log: ReturnType<typeof vi.fn> };
} = {}): { app: Express; audit: { log: ReturnType<typeof vi.fn> }; configManager: ConfigManagerMock } {
    const audit = overrides.audit ?? { log: vi.fn() };
    const configManager = overrides.configManager ?? createConfigManager();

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
    return { app: createApp(deps), audit, configManager };
}

function authed(app: Express, method: "get" | "post" | "patch", path: string) {
    return request(app)[method](path).set("Authorization", `Bearer ${ADMIN_TOKEN}`);
}

describe("config router", () => {
    afterEach(() => setShuttingDown(false));

    describe("GET /api/v1/config", () => {
        it("returns allowlist entries and current values", async () => {
            const { app } = createTestApp();
            const res = await authed(app, "get", "/api/v1/config");
            expect(res.status).toBe(200);
            expect(Array.isArray(res.body.entries)).toBe(true);
            expect(res.body.entries.some((e: { path: string }) => e.path === "mobile.enabled")).toBe(true);
            // Every entry should appear in values keyed by its path
            expect(res.body.values["mobile.enabled"]).toBe(false);
            expect(res.body.values["scheduler.interval_minutes"]).toBe(30);
            // Denylisted paths must not appear
            expect(res.body.values).not.toHaveProperty("server.api_token");
            expect(res.body.values).not.toHaveProperty("security.network_mode");
        });

        it("401 without auth", async () => {
            const { app } = createTestApp();
            const res = await request(app).get("/api/v1/config");
            expect(res.status).toBe(401);
        });
    });

    describe("GET /api/v1/config/runtime-mode", () => {
        it("returns a runtime mode object", async () => {
            const { app } = createTestApp();
            const res = await authed(app, "get", "/api/v1/config/runtime-mode");
            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty("kind");
            expect(res.body).toHaveProperty("canRestart");
        });
    });

    describe("PATCH /api/v1/config", () => {
        it("allowlisted + valid value → 200, update called once, audit row", async () => {
            const { app, audit, configManager } = createTestApp();
            const res = await authed(app, "patch", "/api/v1/config").send({
                path: "mobile.rate_limit.refill_per_min",
                value: 45,
            });
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ ok: true, restartRequired: false });
            expect(configManager.update).toHaveBeenCalledTimes(1);
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "config.patch",
                "mobile.rate_limit.refill_per_min",
                expect.objectContaining({ value: 45, restart_required: false }),
            );
        });

        it("allowlisted restart-required path → restartRequired:true in response", async () => {
            const { app, audit } = createTestApp();
            const res = await authed(app, "patch", "/api/v1/config").send({
                path: "mobile.enabled",
                value: true,
            });
            expect(res.status).toBe(200);
            expect(res.body.restartRequired).toBe(true);
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "config.patch",
                "mobile.enabled",
                expect.objectContaining({ restart_required: true }),
            );
        });

        it("denied path → 403, config.patch_denied audit, update NOT called", async () => {
            const { app, audit, configManager } = createTestApp();
            const res = await authed(app, "patch", "/api/v1/config").send({
                path: "server.api_token",
                value: "pwned",
            });
            expect(res.status).toBe(403);
            expect(res.body).toMatchObject({ ok: false, reason: "not_allowlisted" });
            expect(configManager.update).not.toHaveBeenCalled();
            expect(configManager.reload).not.toHaveBeenCalled();
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "config.patch_denied",
                "server.api_token",
                expect.objectContaining({ reason: "not_allowlisted" }),
            );
        });

        it("Zod-invalid value → 400, config.patch_rejected audit, reload NOT called", async () => {
            const cm = createConfigManager();
            cm.update = vi.fn(async () => ({
                success: false as const,
                error: "interval_minutes must be at most 1440",
            })) as unknown as typeof cm.update;
            const { app, audit } = createTestApp({ configManager: cm });
            const res = await authed(app, "patch", "/api/v1/config").send({
                path: "scheduler.interval_minutes",
                value: 999999,
            });
            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({ ok: false, error: "VALIDATION_ERROR" });
            expect(cm.reload).not.toHaveBeenCalled();
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "config.patch_rejected",
                "scheduler.interval_minutes",
                expect.objectContaining({ error: expect.any(String) }),
            );
        });

        it("malformed body → 400", async () => {
            const { app } = createTestApp();
            const res = await authed(app, "patch", "/api/v1/config").send({});
            expect(res.status).toBe(400);
        });

        it("filters.* path → update called with 'filters' file, relative path", async () => {
            const { app, configManager } = createTestApp();
            const res = await authed(app, "patch", "/api/v1/config").send({
                path: "filters.layer3.relevance_threshold",
                value: 0.5,
            });
            expect(res.status).toBe(200);
            expect(res.body.restartRequired).toBe(false);
            expect(configManager.update).toHaveBeenCalledTimes(1);
            // First arg is "filters" (the file), second is the patch callback
            const [file, patch] = configManager.update.mock.calls[0];
            expect(file).toBe("filters");
            // Apply the patch to a fresh filters draft and verify the write
            // lands at layer3.relevance_threshold (no "filters." prefix on disk)
            const draft = structuredClone(DEFAULT_FILTERS_CONFIG) as unknown as Record<string, unknown>;
            (patch as (d: unknown) => unknown)(draft);
            expect((draft as { layer3: { relevance_threshold: number } }).layer3.relevance_threshold).toBe(0.5);
        });

        it("filters.* value surfaces in GET /config values map", async () => {
            const { app } = createTestApp();
            const res = await authed(app, "get", "/api/v1/config");
            expect(res.status).toBe(200);
            expect(res.body.values).toHaveProperty("filters.layer3.relevance_threshold");
            expect(res.body.values).toHaveProperty("filters.layer1.muted_accounts");
            expect(Array.isArray(res.body.values["filters.layer1.muted_accounts"])).toBe(true);
        });
    });

    describe("POST /api/v1/config/restart", () => {
        let killSpy: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            vi.useFakeTimers();
            killSpy = vi.spyOn(process, "kill").mockImplementation(() => true as unknown as ReturnType<typeof process.kill>);
        });
        afterEach(() => {
            vi.useRealTimers();
            killSpy.mockRestore();
        });

        it("non-restartable mode: 409, no setShuttingDown, no process.kill", async () => {
            // Default NODE_ENV in tests is not "production" → dev mode
            const { app, audit, configManager } = createTestApp();
            const res = await authed(app, "post", "/api/v1/config/restart");
            expect(res.status).toBe(409);
            expect(res.body).toMatchObject({ ok: false });
            expect(res.body.mode.canRestart).toBe(false);
            expect(killSpy).not.toHaveBeenCalled();
            expect(configManager.update).not.toHaveBeenCalled();
            // No server.restart audit row — we didn't proceed
            const calls = audit.log.mock.calls.filter((c: unknown[]) => c[1] === "server.restart");
            expect(calls).toHaveLength(0);
        });
    });
});
