// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 2 — Audit Route Tests
 *
 * Original Shell 3 tests (8) adapted to new API + 11 new tests for Module 2.
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { auditRouter } from "../../../src/server/routes/audit.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

function createMockDb(methods?: Record<string, unknown>) {
    return {
        getAuditLog: vi.fn().mockReturnValue([]),
        getAuditLogCount: vi.fn().mockReturnValue(0),
        ...methods,
    };
}

function createTestApp(dbOverrides?: Record<string, unknown>) {
    const db = createMockDb(dbOverrides);
    const audit = { log: vi.fn() };

    const routeDeps: RouteDependencies = {
        db: db as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: db as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/audit", auditRouter(routeDeps));
        },
    };
    return { app: createApp(deps), db };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("Audit Routes", () => {
    // ── Existing Shell 3 tests (adapted to new response format) ──

    it("#21: GET /audit returns paginated entries", async () => {
        const db = createMockDb({
            getAuditLog: vi.fn().mockReturnValue([
                { id: 1, actor: "system", action: "cycle_completed", target: null, metadata: null, createdAt: "2026-02-28T10:00:00Z" },
            ]),
            getAuditLogCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        expect(res.status).toBe(200);
        expect(res.body.entries).toHaveLength(1);
        expect(res.body.total).toBe(1);
    });

    it("#22: GET /audit?action=cycle_completed filters by action", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?action=cycle_completed");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ actions: ["cycle_completed"] }),
        );
        expect(db.getAuditLogCount).toHaveBeenCalledWith(
            expect.objectContaining({ actions: ["cycle_completed"] }),
        );
    });

    it("#23: GET /audit pagination passes correct offset", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?limit=10&offset=20");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ limit: 10, offset: 20 }),
        );
    });

    it("#24: GET /audit empty → 200 with empty array", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/audit");
        expect(res.status).toBe(200);
        expect(res.body.entries).toEqual([]);
    });

    it("#26: response shape has required fields", async () => {
        const db = createMockDb({
            getAuditLog: vi.fn().mockReturnValue([
                { id: 1, actor: "system", action: "config_update", target: "server.port", metadata: { old: 3000, new: 4000 }, createdAt: "2026-02-28T10:00:00Z" },
            ]),
            getAuditLogCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        const entry = res.body.entries[0];
        expect(entry.id).toBe(1);
        expect(entry.actor).toBe("system");
        expect(entry.action).toBe("config_update");
        expect(entry.target).toBe("server.port");
        expect(entry.createdAt).toBeDefined();
    });

    it("#27: metadata returned as parsed object", async () => {
        const db = createMockDb({
            getAuditLog: vi.fn().mockReturnValue([
                { id: 1, actor: "system", action: "cycle_completed", target: null, metadata: { posts_shown: 5 }, createdAt: "2026-02-28T10:00:00Z" },
            ]),
            getAuditLogCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        expect(typeof res.body.entries[0].metadata).toBe("object");
        expect(res.body.entries[0].metadata.posts_shown).toBe(5);
    });

    it("#28: audit routes require auth", async () => {
        const { app } = createTestApp();
        const res = await request(app).get("/api/v1/audit");
        expect(res.status).toBe(401);
    });

    // ── Shell 4 Module 2: 11 new tests ──

    it("#M2-1: GET /api/audit no params → default limit 100, offset 0", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        expect(res.status).toBe(200);
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ limit: 100, offset: 0 }),
        );
        expect(res.body.limit).toBe(100);
        expect(res.body.offset).toBe(0);
    });

    it("#M2-2: ?actor=operator → only operator entries", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?actor=operator");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ actor: "operator" }),
        );
        expect(db.getAuditLogCount).toHaveBeenCalledWith(
            expect.objectContaining({ actor: "operator" }),
        );
    });

    it("#M2-3: ?action=config_update,scraper_start → comma-separated action filter", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?action=config_update,scraper_start");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({
                actions: ["config_update", "scraper_start"],
            }),
        );
    });

    it("#M2-4: ?after=ISO_DATE → entries after date", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?after=2026-01-01T00:00:00Z");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ after: "2026-01-01T00:00:00Z" }),
        );
    });

    it("#M2-5: ?before=ISO_DATE → entries before date", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?before=2026-12-31T00:00:00Z");
        expect(db.getAuditLog).toHaveBeenCalledWith(
            expect.objectContaining({ before: "2026-12-31T00:00:00Z" }),
        );
    });

    it("#M2-6: ?limit=5&offset=10 → correct pagination", async () => {
        const db = createMockDb({
            getAuditLogCount: vi.fn().mockReturnValue(50),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit?limit=5&offset=10");
        expect(res.status).toBe(200);
        expect(res.body.limit).toBe(5);
        expect(res.body.offset).toBe(10);
        expect(res.body.total).toBe(50);
    });

    it("#M2-7: metadata is JSON object in response, not string", async () => {
        const db = createMockDb({
            getAuditLog: vi.fn().mockReturnValue([
                { id: 1, actor: "operator", action: "config_update", target: "filters.yaml", metadata: { diff: { old: 0.6, new: 0.7 } }, createdAt: "2026-02-28T10:00:00Z" },
            ]),
            getAuditLogCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        expect(res.body.entries[0].metadata).toEqual({ diff: { old: 0.6, new: 0.7 } });
        expect(typeof res.body.entries[0].metadata).toBe("object");
        expect(typeof res.body.entries[0].metadata).not.toBe("string");
    });

    it("#M2-8: response has total, limit, offset fields", async () => {
        const db = createMockDb({
            getAuditLogCount: vi.fn().mockReturnValue(42),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/audit");
        expect(res.body).toHaveProperty("entries");
        expect(res.body).toHaveProperty("total", 42);
        expect(res.body).toHaveProperty("limit", 100);
        expect(res.body).toHaveProperty("offset", 0);
    });

    it("#M2-9: ?actor=invalid → 400 Zod validation error", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/audit?actor=invalid");
        expect(res.status).toBe(400);
    });

    it("#M2-10: ?limit=5000 → 400 (max 1000)", async () => {
        const { app } = createTestApp();
        const res = await authGet(app, "/api/v1/audit?limit=5000");
        expect(res.status).toBe(400);
    });

    it("#M2-11: combined filters → correct results", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/audit?actor=operator&action=config_update&after=2026-01-01T00:00:00Z&before=2026-12-31T00:00:00Z&limit=10&offset=5");
        expect(db.getAuditLog).toHaveBeenCalledWith({
            actor: "operator",
            actions: ["config_update"],
            after: "2026-01-01T00:00:00Z",
            before: "2026-12-31T00:00:00Z",
            limit: 10,
            offset: 5,
        });
        expect(db.getAuditLogCount).toHaveBeenCalledWith({
            actor: "operator",
            actions: ["config_update"],
            after: "2026-01-01T00:00:00Z",
            before: "2026-12-31T00:00:00Z",
        });
    });
});
