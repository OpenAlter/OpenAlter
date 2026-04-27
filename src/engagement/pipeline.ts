// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Engagement Pipeline
 *
 * Orchestrates: viewpoint builder → draft generator → outbound filter → queue.
 * Enforces: W1 (queueing), W2 (rate limit), W4 (URL), W5 (atomic audit),
 *           W6 (filter), W7 (kill switch).
 *
 * Never throws — all errors are captured in result.
 */

import type { DatabaseManager } from '../storage/database.js';
import type { OllamaClient } from '../llm/ollama_client.js';
import type { AuditLogger } from '../storage/audit_logger.js';
import type { EngagementConfig } from '../config/schemas.js';
import type { OperatorIdentity } from '../outbound/types.js';
import { runOutboundFilter } from '../outbound/filter.js';
import { buildViewpoint } from './viewpoint_builder.js';
import type { ViewpointInput } from './viewpoint_builder.js';
import { generateDraft } from './draft_generator.js';
import type { DraftInput } from './draft_generator.js';

// ── Types ─────────────────────────────────────────────────────

/** Minimal post shape — matches L3PostResult.shown subset */
export interface EngagementPost {
    post: { id: string; author: { handle: string }; content: { text: string } };
    l3Output: { relevance: number } | null;
}

export interface EngagementPipelineConfig {
    engagement: EngagementConfig;
    ethicalBoundaries: string[];
    operatorIdentity: OperatorIdentity;
    /** Resolved: engagement.communication_style OR identity.values.communication.join(', ') */
    communicationStyle: string;
    /** Operator values for viewpoint builder prompt */
    operatorValues: string[];
    viewpointModel: string;
    draftModel: string;
}

export interface EngagementPipelineResult {
    postsProcessed: number;
    proposalsGenerated: number;
    proposalsBlocked: number;
    viewpointSkipped: number;
    rateLimitHit: boolean;
}

// ── runEngagementPipeline ─────────────────────────────────────

/**
 * Run engagement pipeline for high-relevance shown posts.
 *
 * Per-post flow:
 * 1. [W7] Check enabled (runtime kill switch overrides config)
 * 2. [W2] Check getDailyOutboundCount() < max_daily
 * 3. Load comments from DB
 * 4. buildViewpoint() — skip if null
 * 5. generateDraft() — skip if null
 * 6. [W4] URL check (already in generateDraft, double-check here not needed)
 * 7. [W6] runOutboundFilter() — PII scrub auto-fix; block if boundary violation
 * 8. [W5] db.getRawDatabase().transaction(() => {
 *      insertOutboundEntry + insertWriteAuditLog atomically
 *    })()
 * 9. [W1] outbound_queue entry now exists — proposal complete
 *
 * Never throws.
 */
export async function runEngagementPipeline(
    shownPosts: EngagementPost[],
    config: EngagementPipelineConfig,
    deps: {
        db: DatabaseManager;
        ollama: OllamaClient;
        auditLogger: AuditLogger;
    },
    runtimeEnabled?: boolean,
): Promise<EngagementPipelineResult> {
    const result: EngagementPipelineResult = {
        postsProcessed: 0,
        proposalsGenerated: 0,
        proposalsBlocked: 0,
        viewpointSkipped: 0,
        rateLimitHit: false,
    };

    try {
        // W7: Kill switch check
        const enabled = runtimeEnabled ?? config.engagement.enabled;
        if (!enabled) return result;

        // W2: Rate limit check (before processing any posts)
        const dailyCount = deps.db.getDailyOutboundCount();
        if (dailyCount >= config.engagement.max_daily) {
            result.rateLimitHit = true;
            return result;
        }

        let remaining = config.engagement.max_daily - dailyCount;

        for (const shownPost of shownPosts) {
            if (remaining <= 0) {
                result.rateLimitHit = true;
                break;
            }

            result.postsProcessed++;

            try {
                // Load comments from DB
                const comments = deps.db.getCommentsForPost(shownPost.post.id);
                const topComments = comments.slice(0, 3).map((c) => ({
                    author: c.author_handle,
                    text: c.text,
                    likes: c.likes,
                }));

                // Step 1: Viewpoint Builder
                const viewpointInput: ViewpointInput = {
                    postText: shownPost.post.content.text,
                    postAuthor: shownPost.post.author.handle,
                    topComments,
                    operatorValues: config.operatorValues,
                    communicationStyle: config.communicationStyle,
                };

                const viewpoint = await buildViewpoint(
                    viewpointInput,
                    deps.ollama,
                    config.viewpointModel,
                );

                if (!viewpoint) {
                    result.viewpointSkipped++;
                    continue;
                }

                // Step 2: Draft Generator
                const draftInput: DraftInput = {
                    postText: shownPost.post.content.text,
                    postAuthor: shownPost.post.author.handle,
                    viewpoint,
                    topComments: topComments.map((c) => ({
                        author: c.author,
                        text: c.text,
                    })),
                    communicationStyle: config.communicationStyle,
                };

                const draftOutput = await generateDraft(
                    draftInput,
                    deps.ollama,
                    config.draftModel,
                );

                if (!draftOutput) {
                    result.viewpointSkipped++;
                    continue;
                }

                // W6: Outbound filter (PII scrub + boundary check)
                const filterResult = await runOutboundFilter(
                    draftOutput.draft,
                    config.operatorIdentity,
                    config.ethicalBoundaries,
                    deps.ollama,
                    deps.db,
                );

                // Block if boundary violation
                if (
                    !filterResult.passed &&
                    filterResult.boundary.result === 'block'
                ) {
                    result.proposalsBlocked++;
                    continue;
                }

                // W5: Atomic transaction — outbound entry + audit log
                const rawDb = deps.db.getRawDatabase();
                const insertTransaction = rawDb.transaction(() => {
                    const outboundId = deps.db.insertOutboundEntry({
                        platform: 'twitter',
                        target_post_id: shownPost.post.id,
                        target_comment_id: null,
                        proposed_text: filterResult.scrubbed_text,
                        confidence: shownPost.l3Output?.relevance ?? null,
                        viewpoint_topic: viewpoint.topic,
                        filter_report: JSON.stringify(filterResult),
                    });

                    deps.db.insertWriteAuditLog({
                        outbound_id: outboundId,
                        action: 'proposed',
                        details: JSON.stringify({
                            viewpoint_topic: viewpoint.topic,
                            draft_reasoning: draftOutput.reasoning,
                        }),
                    });
                });

                insertTransaction();

                // W1: outbound_queue entry now exists
                result.proposalsGenerated++;
                remaining--;
            } catch {
                // Per-post error is non-fatal — continue to next post
            }
        }
    } catch {
        // Pipeline-level error is non-fatal — return partial result
    }

    return result;
}
