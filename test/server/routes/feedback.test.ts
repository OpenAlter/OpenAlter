// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 1 — Operator Feedback Route Tests (8 tests)
 *
 * Tests for POST /api/v1/feedback and GET /api/v1/feedback/stats
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { operatorFeedbackRouter } from "../../../src/server/routes/operator_feedback.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-12345";

function createMockDb(methods?: Record<string, unknown>) {
    return {
        postExists: vi.fn().mockReturnValue(false),
        upsertOperatorFeedback: vi.fn().mockReturnValue({
            enriched: { l3_relevance: null, l2_category: null },
        }),
        getOperatorFeedbackStats: vi.fn().mockReturnValue({
            total: 0,
            positive: 0,
            negative: 0,
            profile_confidence: 0.0,
            recent_7d: { positive: 0, negative: 0 },
            feedback_rate: 0,
        }),
        getOperatorFeedbackForPost: vi.fn().mockReturnValue(null),
        copyEmbeddingToFeedback: vi.fn().mockReturnValue(false),
        ...methods,
    };
}

function createTestApp(
    mockDb: ReturnType<typeof createMockDb>,
    mockAudit?: { log: ReturnType<typeof vi.fn> }
) {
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
            app.use("/api/v1/feedback", operatorFeedbackRouter(routeDeps));
        },
    };
    return { app: createApp(deps), deps, audit, mockDb };
}

function authPost(app: ReturnType<typeof createApp>, path: string, body?: unknown) {
    return request(app)
        .post(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .set("Content-Type", "application/json")
        .send(body as string);
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("Operator Feedback Routes (Shell 6)", () => {
    // ── Test 1: POST /api/v1/feedback → 200 + record in DB ──

    it("#1: POST /api/v1/feedback → 200 with feedback recorded", async () => {
        const db = createMockDb({
            postExists: vi.fn().mockReturnValue(true),
            upsertOperatorFeedback: vi.fn().mockReturnValue({
                enriched: { l3_relevance: 0.85, l2_category: "tech" },
            }),
            getOperatorFeedbackStats: vi.fn().mockReturnValue({
                total: 1, positive: 1, negative: 0,
                profile_confidence: 0.0,
                recent_7d: { positive: 1, negative: 0 },
                feedback_rate: 0.1,
            }),
            copyEmbeddingToFeedback: vi.fn().mockReturnValue(true),
        });
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "post-001",
            feedback: "positive",
        });

        expect(res.status).toBe(200);
        expect(res.body.data.ok).toBe(true);
        expect(res.body.data.feedback).toBe("positive");
        expect(res.body.data.enriched.l3_relevance).toBe(0.85);
        expect(res.body.data.total_feedback).toBe(1);
        expect(db.upsertOperatorFeedback).toHaveBeenCalledWith("post-001", "positive");
    });

    // ── Test 2: POST with nonexistent post_id → 404 ──

    it("#2: POST with nonexistent post_id → 404", async () => {
        const db = createMockDb({ postExists: vi.fn().mockReturnValue(false) });
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "nonexistent",
            feedback: "positive",
        });

        expect(res.status).toBe(404);
        expect(res.body.error).toBe("NOT_FOUND");
    });

    // ── Test 3: POST duplicate → update (not error) ──

    it("#3: POST duplicate → calls upsert (not error)", async () => {
        const upsertFn = vi.fn().mockReturnValue({
            enriched: { l3_relevance: 0.5, l2_category: null },
        });
        const db = createMockDb({
            postExists: vi.fn().mockReturnValue(true),
            upsertOperatorFeedback: upsertFn,
        });
        const { app } = createTestApp(db);

        // First feedback
        await authPost(app, "/api/v1/feedback", {
            post_id: "post-dup",
            feedback: "positive",
        });

        // Second feedback (change mind)
        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "post-dup",
            feedback: "negative",
        });

        expect(res.status).toBe(200);
        expect(upsertFn).toHaveBeenCalledTimes(2);
        expect(upsertFn).toHaveBeenLastCalledWith("post-dup", "negative");
    });

    // ── Test 4: GET /api/v1/feedback/stats → correct counts ──

    it("#4: GET /api/v1/feedback/stats → correct aggregation", async () => {
        const db = createMockDb({
            getOperatorFeedbackStats: vi.fn().mockReturnValue({
                total: 25,
                positive: 15,
                negative: 10,
                profile_confidence: 0.5,
                recent_7d: { positive: 5, negative: 3 },
                feedback_rate: 0.25,
            }),
        });
        const { app } = createTestApp(db);

        const res = await authGet(app, "/api/v1/feedback/stats");

        expect(res.status).toBe(200);
        expect(res.body.data.total).toBe(25);
        expect(res.body.data.positive).toBe(15);
        expect(res.body.data.negative).toBe(10);
        expect(res.body.data.profile_confidence).toBe(0.5);
        expect(res.body.data.recent_7d.positive).toBe(5);
        expect(res.body.data.feedback_rate).toBe(0.25);
    });

    // ── Test 5: Feedback auto-enriches L3 score from filter_results ──

    it("#5: feedback auto-enriches L3 score from filter_results", async () => {
        const db = createMockDb({
            postExists: vi.fn().mockReturnValue(true),
            upsertOperatorFeedback: vi.fn().mockReturnValue({
                enriched: { l3_relevance: 0.92, l2_category: "zprava" },
            }),
        });
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "post-enrich",
            feedback: "positive",
        });

        expect(res.status).toBe(200);
        expect(res.body.data.enriched.l3_relevance).toBe(0.92);
        expect(res.body.data.enriched.l2_category).toBe("zprava");
    });

    // ── Test 6: Zod validation: missing post_id → 400 ──

    it("#6: Zod validation: missing post_id → 400", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            feedback: "positive",
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    // ── Test 7: Zod validation: invalid feedback value → 400 ──

    it("#7: Zod validation: invalid feedback value → 400", async () => {
        const db = createMockDb();
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "post-001",
            feedback: "maybe",
        });

        expect(res.status).toBe(400);
        expect(res.body.error).toBe("VALIDATION_ERROR");
    });

    // ── Test 8: POST triggers embedding copy to feedback_embeddings ──

    it("#8: POST triggers embedding copy to feedback_embeddings", async () => {
        const copyFn = vi.fn().mockReturnValue(true);
        const db = createMockDb({
            postExists: vi.fn().mockReturnValue(true),
            copyEmbeddingToFeedback: copyFn,
        });
        const { app } = createTestApp(db);

        const res = await authPost(app, "/api/v1/feedback", {
            post_id: "post-embed",
            feedback: "negative",
        });

        expect(res.status).toBe(200);
        expect(res.body.data.embedding_copied).toBe(true);
        expect(copyFn).toHaveBeenCalledWith("post-embed", "negative");
    });
});
