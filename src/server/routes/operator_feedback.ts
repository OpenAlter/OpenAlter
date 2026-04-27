// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 1 — Operator Feedback Router (RAG Learning)
 *
 * POST /          — Submit binary feedback (positive/negative) for a post
 * GET /stats      — Get aggregated feedback statistics
 *
 * Separate from Shell 3 feed feedback (approve/reject/rescue).
 * This feedback drives the RAG learning system.
 *
 * @module server/routes/feedback
 */

import { Router, type Request, type Response } from "express";
import { OperatorFeedbackBodySchema } from "./validators.js";
import { ApiError } from "../errors.js";
import { recordOperatorFeedback } from "../../rag/feedback_sink.js";
import type { RouteDependencies } from "./types.js";

export function operatorFeedbackRouter(deps: RouteDependencies): Router {
    const router = Router();

    // POST / — Submit or update operator feedback
    router.post("/", (req: Request, res: Response) => {
        const parsed = OperatorFeedbackBodySchema.safeParse(req.body);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid feedback body", parsed.error.flatten());
        }

        const { post_id, feedback } = parsed.data;

        // Verify post exists
        if (!deps.db.postExists(post_id)) {
            throw ApiError.notFound(`Post ${post_id} not found`);
        }

        const { enriched, embedding_copied } = recordOperatorFeedback(deps.db, post_id, feedback);

        const stats = deps.db.getOperatorFeedbackStats();

        deps.audit.log("operator", "rag_feedback_submitted", post_id, {
            feedback,
            l3_relevance: enriched.l3_relevance,
            l2_category: enriched.l2_category,
            embedding_copied,
        });

        res.json({
            data: {
                ok: true,
                post_id,
                feedback,
                enriched,
                embedding_copied,
                total_feedback: stats.total,
                profile_confidence: stats.profile_confidence,
            },
        });
    });

    // GET /stats — Feedback statistics
    router.get("/stats", (_req: Request, res: Response) => {
        const stats = deps.db.getOperatorFeedbackStats();
        res.json({ data: stats });
    });

    // GET /interest-profile — Current learned interest profile
    router.get("/interest-profile", (_req: Request, res: Response) => {
        const raw = deps.db.getRawDatabase();
        const row = raw.prepare(
            "SELECT version, total_positive, total_negative, top_topics, confidence, last_updated FROM interest_profile ORDER BY id DESC LIMIT 1"
        ).get() as {
            version: number;
            total_positive: number;
            total_negative: number;
            top_topics: string | null;
            confidence: number;
            last_updated: string | null;
        } | undefined;

        if (!row) {
            res.json({
                data: {
                    version: 0,
                    total_positive: 0,
                    total_negative: 0,
                    top_topics: [],
                    confidence: 0,
                    last_updated: null,
                    has_minimum_data: false,
                },
            });
            return;
        }

        let topTopics: string[] = [];
        try {
            topTopics = row.top_topics ? JSON.parse(row.top_topics) : [];
        } catch { /* invalid JSON */ }

        res.json({
            data: {
                version: row.version,
                total_positive: row.total_positive,
                total_negative: row.total_negative,
                top_topics: topTopics,
                confidence: row.confidence,
                last_updated: row.last_updated,
                has_minimum_data: (row.total_positive + row.total_negative) >= 20,
            },
        });
    });

    return router;
}
