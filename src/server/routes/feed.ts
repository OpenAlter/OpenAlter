// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 4 — Feed Router
 *
 * GET /          — paginated feed
 * GET /:id       — post detail
 * POST /:id/feedback — submit/update feedback
 *
 * @module server/routes/feed
 */

import { Router, type Request, type Response } from "express";
import { FeedQuerySchema, FeedSinceQuerySchema, FeedbackBodySchema } from "./validators.js";
import { ApiError } from "../errors.js";
import { requireScope } from "../auth/scope_middleware.js";
import { getFeedVersion } from "../../utils/feed_version.js";
import { actionToRagLabel, recordOperatorFeedback } from "../../rag/feedback_sink.js";
import { signMediaUrl } from "./media.js";
import type { NormalizedMedia } from "../../schemas/normalized_post.js";
import type { RouteDependencies } from "./types.js";

const MOBILE_FEED_PAGE_LIMIT = 200;

function tryParseJson(value: string | null): unknown {
    if (!value) return null;
    try { return JSON.parse(value); } catch { return null; }
}

/**
 * Parse `posts.media_json` and, for entries where the downloader has populated
 * `local_path` / `local_poster_path`, add signed `local_url` / `local_poster_url`
 * fields so the dashboard can load the file without a Bearer header. Returns
 * the raw string if no `apiToken` is configured so callers can still fall back
 * to remote URLs.
 */
function enrichMediaJson(
    raw: string | null,
    apiToken: string | undefined,
    postId: string,
): string | null {
    if (!raw || !apiToken) return raw;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return raw; }
    if (!Array.isArray(parsed)) return raw;
    const enriched = (parsed as NormalizedMedia[]).map((entry, i) => {
        const out: NormalizedMedia & { local_url?: string; local_poster_url?: string } = { ...entry };
        if (entry.local_path) {
            out.local_url = signMediaUrl(apiToken, postId, i, "media");
        }
        if (entry.local_poster_path) {
            out.local_poster_url = signMediaUrl(apiToken, postId, i, "poster");
        }
        return out;
    });
    return JSON.stringify(enriched);
}

/**
 * Shell 15: per-request audit row for mobile feedback writes. Intentionally
 * stores NO projection of the user's note (not even a boolean "non-empty") —
 * a side-channel on behavior is not worth the marginal debugging value.
 */
function logMobileFeedback(
    deps: RouteDependencies,
    req: Request,
    postId: string,
    action: string,
): void {
    if (req.auth?.kind !== "mobile") return;
    deps.audit.log(`mobile:${req.auth.deviceId}` as never, "mobile.feedback", postId, {
        device_name: req.auth.deviceName,
        token_prefix: req.auth.tokenPrefix,
        feedback_action: action,
    });
}

function mapToFeedPost(row: Record<string, unknown>, apiToken: string | undefined) {
    return {
        id: row.id,
        platform: row.platform,
        author: {
            handle: row.author_handle,
            displayName: row.author_display_name,
        },
        content: row.content_text,
        contentLang: row.content_lang,
        mediaJson: enrichMediaJson(
            (row.media_json ?? null) as string | null,
            apiToken,
            row.id as string,
        ),
        rawUrl: row.raw_url,
        createdAt: row.created_at,
        scrapedAt: row.scraped_at,
        l2Category: row.l2_category,
        l2Confidence: row.l2_confidence,
        l3Relevance: row.l3_relevance,
        l3Summary: row.l3_summary,
        finalStatus: row.final_status,
        feedback: row.feedback_action
            ? { action: row.feedback_action, note: row.feedback_note }
            : null,
        // Shell 9: cross-validation icons
        disagreementFlag: row.disagreement_flag === 1,
        hasDissentingView: row.dissenting_view_id != null,
    };
}

function mapToPostDetail(row: Record<string, unknown>, apiToken: string | undefined) {
    return {
        ...mapToFeedPost(row, apiToken),
        l1Passed: row.l1_passed === 1,
        l1Reason: row.l1_reason,
        l2Sentiment: row.l2_sentiment,
        l3Reason: row.l3_reason,
        metricsLikes: row.metrics_likes,
        metricsReposts: row.metrics_reposts,
        metricsReplies: row.metrics_replies,
    };
}

export function feedRouter(deps: RouteDependencies): Router {
    const router = Router();

    // GET / — paginated feed. When `?since=<N>` is present, serves the mobile
    // incremental-sync envelope (Shell 15). Otherwise, the existing page/limit
    // feed (dashboard path).
    router.get("/", (req: Request, res: Response) => {
        if (typeof req.query.since !== "undefined") {
            const sinceParsed = FeedSinceQuerySchema.safeParse(req.query);
            if (!sinceParsed.success) {
                throw ApiError.badRequest("Invalid ?since parameter", sinceParsed.error.flatten());
            }
            const { since } = sinceParsed.data;
            const rows = deps.db.getShownPostsSince(since, MOBILE_FEED_PAGE_LIMIT + 1) as unknown as Array<Record<string, unknown>>;
            const hasMore = rows.length > MOBILE_FEED_PAGE_LIMIT;
            const page = hasMore ? rows.slice(0, MOBILE_FEED_PAGE_LIMIT) : rows;
            const items = page.map((r) => mapToFeedPost(r, deps.apiToken));
            const lastVersion = page.length > 0
                ? Number((page[page.length - 1] as { shown_at_version: unknown }).shown_at_version)
                : since;
            res.json({
                items,
                feedVersion: getFeedVersion(deps.db),
                hasMore,
                nextSince: lastVersion,
            });
            return;
        }

        const parsed = FeedQuerySchema.safeParse(req.query);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid query parameters", parsed.error.flatten());
        }

        const { page, limit, sort } = parsed.data;
        const rows = deps.db.getFeedPosts({ page, limit, sort });
        const total = deps.db.getFeedPostCount();

        res.json({
            data: rows.map((r) => mapToFeedPost(r, deps.apiToken)),
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit) || 1,
            },
        });
    });

    // GET /:id — post detail
    router.get("/:id", (req: Request, res: Response) => {
        const postId = req.params.id as string;
        const row = deps.db.getPostDetail(postId);
        if (!row) {
            throw ApiError.notFound(`Post ${postId} not found`);
        }

        const detail = mapToPostDetail(row, deps.apiToken);

        // Shell 9: attach cross-validation + dissenting view data
        const cvRow = deps.db.getCrossValidationForPost(postId);
        const dvRow = deps.db.getDissentingViewForPost(postId);

        const crossValidation = cvRow ? {
            performed: true,
            primaryModel: cvRow.primary_model,
            primaryScore: cvRow.primary_score,
            validatorModel: cvRow.validator_model,
            validatorScore: cvRow.validator_score,
            agreement: cvRow.agreement === 1,
            delta: cvRow.disagreement_delta,
        } : null;

        const dissentingView = dvRow ? {
            triggerReason: dvRow.trigger_reason,
            model: dvRow.generated_by_model,
            checks: tryParseJson(dvRow.checks as string),
            applicableCount: dvRow.applicable_count,
            hasAlternative: dvRow.has_alternative === 1,
            alternativeInterpretation: dvRow.alternative_interpretation,
            confidence: dvRow.confidence,
        } : null;

        res.json({ data: { ...detail, crossValidation, dissentingView } });
    });

    // POST /:id/feedback — submit or update feedback
    router.post(
        "/:id/feedback",
        requireScope("admin", "mobile:feedback"),
        (req: Request, res: Response) => {
            const parsed = FeedbackBodySchema.safeParse(req.body);
            if (!parsed.success) {
                throw ApiError.badRequest("Invalid feedback body", parsed.error.flatten());
            }

            const postId = req.params.id as string;
            const row = deps.db.getPostDetail(postId);
            if (!row) {
                throw ApiError.notFound(`Post ${postId} not found`);
            }

            const { action, note } = parsed.data;
            const existing = deps.db.getFeedback(postId);

            if (existing) {
                deps.db.updateFeedback(postId, action, note);
            } else {
                deps.db.insertFeedback(postId, action, note);
            }

            const ragLabel = actionToRagLabel(action);
            if (ragLabel) {
                try {
                    const { embedding_copied } = recordOperatorFeedback(deps.db, postId, ragLabel);
                    if (!embedding_copied) {
                        console.warn(`[rag-mirror] no embedding yet for post=${postId}; operator_feedback recorded without vector`);
                    }
                } catch (err) {
                    console.warn(`[rag-mirror] failed to mirror feedback for post=${postId}: ${String(err)}`);
                }
            }

            deps.audit.log("operator", "feedback_submitted", postId, {
                action,
                ...(existing ? { updated: true } : { created: true }),
            });
            if (req.auth?.kind === "mobile") {
                logMobileFeedback(deps, req, postId, action);
            }

            if (existing) {
                res.json({ data: { updated: true, action } });
            } else {
                res.status(201).json({ data: { created: true, action } });
            }
        },
    );

    return router;
}
