// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 4 — Feed Route Tests (20 tests)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { feedRouter } from "../../../src/server/routes/feed.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

function mockFeedRow(overrides?: Partial<Record<string, unknown>>) {
    return {
        id: "post_001",
        platform: "twitter",
        author_handle: "@user",
        author_display_name: "User",
        content_text: "Test content",
        content_lang: "en",
        raw_url: "https://twitter.com/user/1",
        created_at: "2026-02-28T12:00:00Z",
        scraped_at: "2026-02-28T12:30:00Z",
        l2_category: "tech",
        l2_confidence: 0.9,
        l3_relevance: 0.85,
        l3_summary: "Summary of post",
        final_status: "shown",
        feedback_action: null,
        feedback_note: null,
        ...overrides,
    };
}

function mockDetailRow(overrides?: Partial<Record<string, unknown>>) {
    return {
        ...mockFeedRow(),
        l1_passed: 1,
        l1_reason: null,
        l2_sentiment: 0.7,
        l3_reason: "Relevant to AI",
        media_json: null,
        metrics_likes: 42,
        metrics_reposts: 5,
        metrics_replies: 3,
        ...overrides,
    };
}

function createMockDb(methods?: Record<string, unknown>) {
    return {
        getFeedPosts: vi.fn().mockReturnValue([]),
        getFeedPostCount: vi.fn().mockReturnValue(0),
        getPostDetail: vi.fn().mockReturnValue(null),
        getFeedback: vi.fn().mockReturnValue(null),
        insertFeedback: vi.fn(),
        updateFeedback: vi.fn(),
        getQuarantinePosts: vi.fn().mockReturnValue([]),
        getQuarantineCount: vi.fn().mockReturnValue(0),
        rescuePost: vi.fn(),
        // Shell 9: cross-validation + dissenting view
        getCrossValidationForPost: vi.fn().mockReturnValue(null),
        getDissentingViewForPost: vi.fn().mockReturnValue(null),
        // Shell 6 RAG mirror (wired via feed.ts POST /:id/feedback)
        upsertOperatorFeedback: vi.fn().mockReturnValue({ enriched: { l3_relevance: null, l2_category: null } }),
        copyEmbeddingToFeedback: vi.fn().mockReturnValue(true),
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
            app.use("/api/v1/feed", feedRouter(routeDeps));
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

describe("Feed Routes", () => {
    // ── GET / (paginated list) ────────────────────────────

    it("#1: returns paginated feed with default params", async () => {
        const db = createMockDb({
            getFeedPosts: vi.fn().mockReturnValue([mockFeedRow()]),
            getFeedPostCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed");
        expect(res.status).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.pagination.page).toBe(1);
        expect(res.body.pagination.total).toBe(1);
    });

    it("#2: passes page/limit/sort to DB method", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        await authGet(app, "/api/v1/feed?page=2&limit=10&sort=time");
        expect(db.getFeedPosts).toHaveBeenCalledWith({ page: 2, limit: 10, sort: "time" });
    });

    it("#3: returns empty feed gracefully", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed");
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([]);
        expect(res.body.pagination.total).toBe(0);
    });

    it("#4: rejects invalid page (0)", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed?page=0");
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    it("#5: rejects limit > 100", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed?limit=200");
        expect(res.status).toBe(400);
    });

    it("#6: rejects invalid sort value", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed?sort=invalid");
        expect(res.status).toBe(400);
    });

    it("#7: maps DB row to API response format", async () => {
        const db = createMockDb({
            getFeedPosts: vi.fn().mockReturnValue([mockFeedRow()]),
            getFeedPostCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed");
        const post = res.body.data[0];
        expect(post.id).toBe("post_001");
        expect(post.author.handle).toBe("@user");
        expect(post.author.displayName).toBe("User");
        expect(post.l3Relevance).toBe(0.85);
        expect(post.feedback).toBeNull();
    });

    it("#8: includes feedback when present", async () => {
        const db = createMockDb({
            getFeedPosts: vi.fn().mockReturnValue([
                mockFeedRow({ feedback_action: "approve", feedback_note: "good post" }),
            ]),
            getFeedPostCount: vi.fn().mockReturnValue(1),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed");
        expect(res.body.data[0].feedback).toEqual({ action: "approve", note: "good post" });
    });

    it("#9: calculates totalPages correctly", async () => {
        const db = createMockDb({ getFeedPostCount: vi.fn().mockReturnValue(45) });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed?limit=20");
        expect(res.body.pagination.totalPages).toBe(3);
    });

    // ── GET /:id (post detail) ────────────────────────────

    it("#10: returns post detail", async () => {
        const db = createMockDb({ getPostDetail: vi.fn().mockReturnValue(mockDetailRow()) });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed/post_001");
        expect(res.status).toBe(200);
        expect(res.body.data.id).toBe("post_001");
        expect(res.body.data.l1Passed).toBe(true);
        expect(res.body.data.metricsLikes).toBe(42);
    });

    it("#11: returns 404 for nonexistent post", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed/nonexistent");
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });

    it("#12: detail includes full content (not truncated)", async () => {
        const longContent = "x".repeat(1000);
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow({ content_text: longContent })),
        });
        const { app } = createTestApp(db);
        const res = await authGet(app, "/api/v1/feed/post_001");
        expect(res.body.data.content.length).toBe(1000);
    });

    // ── POST /:id/feedback ────────────────────────────────

    it("#13: creates feedback with approve action", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "approve" });
        expect(res.status).toBe(201);
        expect(res.body.data.created).toBe(true);
        expect(db.insertFeedback).toHaveBeenCalledWith("post_001", "approve", undefined);
    });

    it("#14: creates feedback with reject action and note", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", {
            action: "reject",
            note: "not relevant",
        });
        expect(res.status).toBe(201);
        expect(db.insertFeedback).toHaveBeenCalledWith("post_001", "reject", "not relevant");
    });

    it("#15: updates existing feedback", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
            getFeedback: vi.fn().mockReturnValue({ action: "reject", note: null, created_at: "2026-01-01" }),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "approve" });
        expect(res.status).toBe(200);
        expect(res.body.data.updated).toBe(true);
        expect(db.updateFeedback).toHaveBeenCalledWith("post_001", "approve", undefined);
    });

    it("#16: returns 404 for feedback on nonexistent post", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/nonexistent/feedback", { action: "approve" });
        expect(res.status).toBe(404);
    });

    it("#17: rejects invalid action", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "invalid" });
        expect(res.status).toBe(400);
    });

    it("#18: rejects note exceeding 280 chars", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", {
            action: "approve",
            note: "x".repeat(281),
        });
        expect(res.status).toBe(400);
    });

    it("#19: logs feedback to audit", async () => {
        const audit = { log: vi.fn() };
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db, audit);
        await authPost(app, "/api/v1/feed/post_001/feedback", { action: "approve" });
        expect(audit.log).toHaveBeenCalledWith(
            "operator",
            "feedback_submitted",
            "post_001",
            expect.objectContaining({ action: "approve" }),
        );
    });

    it("#20: rejects empty body", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", {});
        expect(res.status).toBe(400);
    });

    it("#21: mirrors approve action to RAG learning tables", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "approve" });
        expect(res.status).toBe(201);
        expect(db.upsertOperatorFeedback).toHaveBeenCalledWith("post_001", "positive");
        expect(db.copyEmbeddingToFeedback).toHaveBeenCalledWith("post_001", "positive");
    });

    it("#22: mirrors reject action to RAG learning tables", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "reject" });
        expect(res.status).toBe(201);
        expect(db.upsertOperatorFeedback).toHaveBeenCalledWith("post_001", "negative");
        expect(db.copyEmbeddingToFeedback).toHaveBeenCalledWith("post_001", "negative");
    });

    it("#23: mirror failure does not break Shell 3 feedback response", async () => {
        const db = createMockDb({
            getPostDetail: vi.fn().mockReturnValue(mockDetailRow()),
            upsertOperatorFeedback: vi.fn().mockImplementation(() => { throw new Error("simulated DB fault"); }),
        });
        const { app } = createTestApp(db);
        const res = await authPost(app, "/api/v1/feed/post_001/feedback", { action: "approve" });
        expect(res.status).toBe(201);
        expect(res.body.data).toEqual({ created: true, action: "approve" });
        expect(db.insertFeedback).toHaveBeenCalledWith("post_001", "approve", undefined);
    });
});
