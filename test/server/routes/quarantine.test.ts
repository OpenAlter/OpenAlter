// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 10 Module 1 — Quarantine Route Tests (15 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { quarantineRouter } from "../../../src/server/routes/quarantine.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

function createMockDb(methods?: Record<string, unknown>) {
    return {
        // Shell 10 quarantine_log methods
        getQuarantineList: vi.fn().mockReturnValue({ items: [], total: 0 }),
        getQuarantineStats: vi.fn().mockReturnValue({
            total: 0, by_level: {}, by_reason: {}, rescued_count: 0,
        }),
        getQuarantineBadgeCount: vi.fn().mockReturnValue(0),
        rescueQuarantinePost: vi.fn().mockReturnValue({ postId: "post_q01" }),
        getRawDatabase: vi.fn().mockReturnValue({
            prepare: vi.fn().mockReturnValue({
                get: vi.fn().mockReturnValue(null),
            }),
        }),
        // Shell 6 operator feedback
        upsertOperatorFeedback: vi.fn().mockReturnValue({ enriched: { l3_relevance: null, l2_category: null } }),
        copyEmbeddingToFeedback: vi.fn().mockReturnValue(false),
        // Legacy Shell 3 methods (for backward compat)
        getQuarantinePosts: vi.fn().mockReturnValue([]),
        getQuarantineCount: vi.fn().mockReturnValue(0),
        rescuePost: vi.fn(),
        getPostDetail: vi.fn().mockReturnValue(null),
        getFeedback: vi.fn().mockReturnValue(null),
        insertFeedback: vi.fn(),
        getFeedPosts: vi.fn().mockReturnValue([]),
        getFeedPostCount: vi.fn().mockReturnValue(0),
        postExists: vi.fn().mockReturnValue(true),
        ...methods,
    };
}

function createTestApp(mockDb: ReturnType<typeof createMockDb>, mockAudit?: { log: ReturnType<typeof vi.fn> }) {
    const audit = mockAudit ?? { log: vi.fn() };
    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: mockDb as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            const routeDeps: RouteDependencies = {
                db: mockDb as unknown as RouteDependencies["db"],
                audit: audit as unknown as RouteDependencies["audit"],
            };
            app.use("/api/v1/quarantine", quarantineRouter(routeDeps));
        },
    };
    return { app: createApp(deps), deps, audit, mockDb };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

function authPost(app: ReturnType<typeof createApp>, path: string, body?: unknown) {
    return request(app)
        .post(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .set("Content-Type", "application/json")
        .send(body as string);
}

describe("Shell 10: Quarantine Routes", () => {
    // ── GET / ────────────────────────────────────────────

    it("returns paginated quarantine with default params (review tab)", async () => {
        const mockItem = {
            id: 1, post_id: "post_q01", platform: "twitter",
            author_handle: "@user", author_display_name: "User",
            content_text: "Test", content_lang: "en", raw_url: "https://x.com/1",
            post_created_at: "2026-03-20T10:00:00Z", scraped_at: "2026-03-20T10:30:00Z",
            filter_level: "L2", rejection_reason: "spam",
            rejection_detail: "Category: spam", l2_relevance: 0.85,
            l2_category: "spam", l3_relevance: null, l3_summary: null,
            values_applied: null, rescued: 0, rescued_at: null,
            created_at: "2026-03-20T10:30:00Z",
        };
        const db = createMockDb({
            getQuarantineList: vi.fn().mockReturnValue({ items: [mockItem], total: 1 }),
            getQuarantineStats: vi.fn().mockReturnValue({
                total: 1, by_level: { L2: 1 }, by_reason: { spam: 1 }, rescued_count: 0,
            }),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/quarantine");
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.pagination.total).toBe(1);
        expect(res.body.stats).toBeDefined();
        expect(res.body.stats.total).toBe(1);
    });

    it("passes tab=review to DB getQuarantineList", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?tab=review");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ tab: "review" }),
        );
    });

    it("passes tab=technical to DB getQuarantineList", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?tab=technical");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ tab: "technical" }),
        );
    });

    it("passes tab=all to DB getQuarantineList", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?tab=all");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ tab: "all" }),
        );
    });

    it("rejects invalid tab value", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/quarantine?tab=invalid");
        expect(res.status).toBe(400);
    });

    it("passes filter_level to DB", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?filter_level=L3");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ filter_level: "L3" }),
        );
    });

    it("passes reason filter to DB", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?reason=blocklist_keyword");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ reason: "blocklist_keyword" }),
        );
    });

    it("returns stats in response", async () => {
        const db = createMockDb({
            getQuarantineStats: vi.fn().mockReturnValue({
                total: 10, by_level: { L1: 3, L2: 4, L3: 3 },
                by_reason: { dedup: 3, spam: 4, below_threshold: 3 },
                rescued_count: 2,
            }),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/quarantine");
        expect(res.body.stats.by_level.L1).toBe(3);
        expect(res.body.stats.rescued_count).toBe(2);
    });

    it("pagination with per_page works", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine?page=2&per_page=10");
        expect(db.getQuarantineList).toHaveBeenCalledWith(
            expect.objectContaining({ page: 2, per_page: 10 }),
        );
    });

    // ── POST /:id/rescue ────────────────────────────────

    it("rescues quarantine entry and creates feedback", async () => {
        const db = createMockDb({
            getRawDatabase: vi.fn().mockReturnValue({
                prepare: vi.fn().mockReturnValue({
                    get: vi.fn().mockReturnValue({
                        id: 1, post_id: "post_q01", rejection_reason: "spam", rescued: 0,
                    }),
                }),
            }),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/quarantine/1/rescue");
        expect(res.status).toBe(200);
        expect(res.body.data.rescued).toBe(true);
        expect(res.body.data.post_id).toBe("post_q01");
        expect(db.rescueQuarantinePost).toHaveBeenCalledWith(1);
        expect(db.upsertOperatorFeedback).toHaveBeenCalledWith("post_q01", "positive");
    });

    it("rejects rescue for dedup entries with 400", async () => {
        const db = createMockDb({
            getRawDatabase: vi.fn().mockReturnValue({
                prepare: vi.fn().mockReturnValue({
                    get: vi.fn().mockReturnValue({
                        id: 2, post_id: "post_dup", rejection_reason: "dedup", rescued: 0,
                    }),
                }),
            }),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/quarantine/2/rescue");
        expect(res.status).toBe(400);
        expect(db.rescueQuarantinePost).not.toHaveBeenCalled();
    });

    it("returns 404 for rescue of nonexistent entry", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/quarantine/99999/rescue");
        expect(res.status).toBe(404);
    });

    it("logs rescue to audit log", async () => {
        const audit = { log: vi.fn() };
        const db = createMockDb({
            getRawDatabase: vi.fn().mockReturnValue({
                prepare: vi.fn().mockReturnValue({
                    get: vi.fn().mockReturnValue({
                        id: 1, post_id: "post_q01", rejection_reason: "spam", rescued: 0,
                    }),
                }),
            }),
        });
        const { app } = createTestApp(db, audit);
        await authPost(app, "/api/v1/quarantine/1/rescue");
        expect(audit.log).toHaveBeenCalledWith(
            "operator", "quarantine_rescue", "post_q01",
            expect.objectContaining({ quarantine_id: 1 }),
        );
    });

    // ── GET /badge ──────────────────────────────────────

    it("returns badge count", async () => {
        const db = createMockDb({
            getQuarantineBadgeCount: vi.fn().mockReturnValue(5),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/quarantine/badge");
        expect(res.status).toBe(200);
        expect(res.body.data.count).toBe(5);
    });

    it("passes since parameter to badge query", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/quarantine/badge?since=2026-03-20T00:00:00Z");
        expect(db.getQuarantineBadgeCount).toHaveBeenCalledWith("2026-03-20T00:00:00Z");
    });
});
