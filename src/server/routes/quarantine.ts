// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 10 Module 1 — Quarantine Router (Enhanced)
 *
 * GET /          — paginated quarantine from quarantine_log (review/technical/all tabs)
 * POST /:id/rescue — rescue quarantine entry, create positive feedback
 * GET /badge     — review-worthy count for dashboard badge
 *
 * @module server/routes/quarantine
 */

import { Router, type Request, type Response } from "express";
import { QuarantineQuerySchema } from "./validators.js";
import { ApiError } from "../errors.js";
import { requireScope } from "../auth/scope_middleware.js";
import type { RouteDependencies } from "./types.js";

export function quarantineRouter(deps: RouteDependencies): Router {
    const router = Router();

    // GET / — paginated quarantine from quarantine_log
    router.get("/", (req: Request, res: Response) => {
        const parsed = QuarantineQuerySchema.safeParse(req.query);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid query parameters", parsed.error.flatten());
        }

        const params = parsed.data;
        const per_page = params.per_page ?? params.limit ?? 20;

        const { items, total } = deps.db.getQuarantineList({
            tab: params.tab,
            filter_level: params.filter_level,
            reason: params.reason,
            rescued: params.rescued === 'true' ? true : params.rescued === 'false' ? false : undefined,
            page: params.page,
            per_page,
            sort: params.sort,
            date_from: params.date_from,
            date_to: params.date_to,
        });

        const stats = deps.db.getQuarantineStats(params.tab);

        res.json({
            data: items.map(mapToQuarantineItem),
            pagination: {
                page: params.page,
                per_page,
                total,
                total_pages: Math.ceil(total / per_page) || 1,
            },
            stats,
        });
    });

    // GET /badge — review-worthy count
    router.get("/badge", (req: Request, res: Response) => {
        const since = typeof req.query.since === 'string' ? req.query.since : undefined;
        const count = deps.db.getQuarantineBadgeCount(since);
        res.json({ data: { count } });
    });

    // POST /:id/rescue — rescue quarantine entry
    router.post("/:id/rescue", requireScope("admin", "mobile:rescue"), (req: Request, res: Response) => {
        const quarantineId = parseInt(String(req.params.id), 10);
        if (isNaN(quarantineId)) {
            throw ApiError.badRequest("Invalid quarantine ID");
        }

        // Check entry exists
        const raw = deps.db.getRawDatabase();
        const entry = raw.prepare(
            'SELECT id, post_id, rejection_reason, rescued FROM quarantine_log WHERE id = ?'
        ).get(quarantineId) as { id: number; post_id: string; rejection_reason: string; rescued: number } | undefined;

        if (!entry) {
            throw ApiError.notFound(`Quarantine entry ${quarantineId} not found`);
        }

        // Dedup rescue is pointless
        if (entry.rejection_reason === 'dedup') {
            throw ApiError.badRequest("Cannot rescue dedup entries — duplicate content cannot be un-duplicated");
        }

        // Already rescued
        if (entry.rescued === 1) {
            res.json({ data: { rescued: true, post_id: entry.post_id, already_rescued: true } });
            return;
        }

        // Execute rescue
        const { postId } = deps.db.rescueQuarantinePost(quarantineId);

        // Create positive feedback via operator_feedback (RAG learning)
        let feedbackCreated = false;
        try {
            deps.db.upsertOperatorFeedback(postId, 'positive');
            deps.db.copyEmbeddingToFeedback(postId, 'positive');
            feedbackCreated = true;
        } catch {
            // Feedback creation failure should not block rescue
        }

        // Audit log
        deps.audit.log("operator", "quarantine_rescue", postId, {
            quarantine_id: quarantineId,
            feedback_created: feedbackCreated,
        });

        // Shell 15: additional per-device audit row for mobile-origin rescues.
        if (req.auth?.kind === "mobile") {
            deps.audit.log(`mobile:${req.auth.deviceId}` as never, "mobile.rescue", postId, {
                device_name: req.auth.deviceName,
                token_prefix: req.auth.tokenPrefix,
                quarantine_id: quarantineId,
            });
        }

        res.json({
            data: {
                rescued: true,
                post_id: postId,
                feedback_created: feedbackCreated,
            },
        });
    });

    return router;
}

function mapToQuarantineItem(row: Record<string, unknown>) {
    return {
        id: row.id,
        post_id: row.post_id,
        platform: row.platform,
        author: {
            handle: row.author_handle,
            displayName: row.author_display_name,
        },
        content: row.content_text,
        contentLang: row.content_lang,
        rawUrl: row.raw_url,
        postCreatedAt: row.post_created_at,
        scrapedAt: row.scraped_at,
        filterLevel: row.filter_level,
        rejectionReason: row.rejection_reason,
        rejectionDetail: row.rejection_detail,
        l2Relevance: row.l2_relevance,
        l2Category: row.l2_category,
        l3Relevance: row.l3_relevance,
        l3Summary: row.l3_summary,
        valuesApplied: row.values_applied,
        rescued: row.rescued === 1,
        rescuedAt: row.rescued_at,
        createdAt: row.created_at,
    };
}
