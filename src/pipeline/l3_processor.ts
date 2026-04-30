// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 7 — L3 Processor
 *
 * L3 Scorer — orchestrates per-post LLM relevance scoring.
 * Calls Module 4 (sanitizer) for prompt assembly, Module 3 (OllamaClient)
 * for LLM inference, Module 5 (validator) for output validation.
 *
 * Imports callWithRetry from L2 processor (shared retry logic).
 *
 * Implements:
 * - specs/shell2-scope-module7-l2l3-processors.md (L3 section)
 * - trust-boundaries.md §9.3 (via Module 4 delegation — TB-13)
 *
 * @module pipeline
 */

import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { OllamaClient } from "../llm/ollama_client.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { MediaDownloadQueue } from "../media/queue.js";
import type {
    L2Output,
    L3Output,
    SemanticIssue,
} from "../llm/output_validator.js";
import type { InterestsConfig, L3RequestConfig } from "../llm/sanitizer.js";
import { buildL3Request } from "../llm/sanitizer.js";
import { validateL3Output } from "../llm/output_validator.js";
import { callWithRetry } from "./l2_processor.js";
import { findSimilarPosts, deserializeVector } from "../rag/vector_search.js";
import { buildInterestProfile, updateDecayWeights } from "../rag/interest_profile.js";
import { buildRAGContext, RAG_CONFIDENCE_THRESHOLD } from "../rag/context_builder.js";
import type { InterestProfile } from "../types/feedback.js";

// ═══════════════════════════════════════════════════════════════
// TypeScript Interfaces
// ═══════════════════════════════════════════════════════════════

/** Config for L3 processor */
export interface L3ProcessorConfig {
    /** L3 model name (from filters.yaml layer3.model) */
    model: string;
    /** Max post text length before LLM (default 8000) */
    truncateLimit: number;
    /** Max LLM output tokens (num_predict, default 512) */
    maxOutputTokens: number;
    /** Max retry attempts (default 2 → 3 total) */
    maxRetries: number;
    /** Whether Ollama supports Structured Outputs */
    useStructuredOutputs: boolean;
    /** Relevance threshold — posts >= threshold shown on dashboard (default 0.3) */
    relevanceThreshold: number;
    /** Cycle ID for filter_results DB writes */
    cycleId: string;
    /** Shell 8: Values fragment for L3 system prompt (epistemic+deliberative+ethical). Empty string = no values. */
    valuesL3Fragment: string;
}

/** Dependencies injected into L3 processor (same shape as L2) */
export interface L3Dependencies {
    ollama: OllamaClient;
    db: DatabaseManager;
    auditLogger: AuditLogger;
    /** Optional media download queue. In feed_only mode, shown posts are enqueued after markPostShownWithVersion. */
    mediaQueue?: MediaDownloadQueue;
    /** Optional cycle-level abort signal forwarded into ollama calls. */
    signal?: AbortSignal;
}

/** Input to L3 — post that passed L2 with its L2 output */
export interface L2PassedPost {
    /** Original post */
    post: NormalizedPost;
    /** L2 categorization result */
    l2Output: L2Output;
}

/** Per-post L3 processing result */
export interface L3PostResult {
    /** Original post */
    post: NormalizedPost;
    /** L3 processing status */
    status: "scored" | "failed";
    /** L3 output if successful */
    l3Output: L3Output | null;
    /** L2 output from previous stage */
    l2Output: L2Output;
    /** Whether post is shown on dashboard (relevance >= threshold) */
    shown: boolean;
    /** Semantic issues from validator */
    issues: SemanticIssue[];
    /** Number of LLM call attempts */
    attempts: number;
    /** Token usage */
    tokenUsage: { prompt: number; completion: number } | null;
    /** Error message if failed */
    error: string | null;
}

/** Aggregate result from processL3() */
export interface L3ProcessorResult {
    /** Posts shown on dashboard (relevance >= threshold) */
    shown: L3PostResult[];
    /** Posts stored but not shown (relevance < threshold) */
    belowThreshold: L3PostResult[];
    /** Posts that failed L3 processing */
    failed: L3PostResult[];
    /** Aggregate stats */
    stats: {
        total: number;
        shown: number;
        belowThreshold: number;
        failed: number;
        totalRetries: number;
        totalTokensPrompt: number;
        totalTokensCompletion: number;
        avgRelevance: number;
    };
}

// ═══════════════════════════════════════════════════════════════
// Per-Post L3 Processing (private)
// ═══════════════════════════════════════════════════════════════

/**
 * Process a single post through L3 relevance scoring.
 *
 * TB-13: Uses buildL3Request() from Module 4 — NEVER constructs
 * OllamaChatRequest directly.
 */
async function processOneL3(
    l2Post: L2PassedPost,
    interests: InterestsConfig,
    config: L3ProcessorConfig,
    deps: L3Dependencies,
    ragContext?: string,
): Promise<L3PostResult> {
    const post = l2Post.post;

    // 1. Build request via Module 4 (§9.3 enforcement — TB-13)
    const l3RequestConfig: L3RequestConfig = {
        model: config.model,
        truncateLimit: config.truncateLimit,
        maxOutputTokens: config.maxOutputTokens,
    };
    let request = buildL3Request(post, interests, l3RequestConfig, ragContext, config.valuesL3Fragment);

    // 2. Override format if Structured Outputs not supported (TB-16)
    if (!config.useStructuredOutputs) {
        request = { ...request, format: "json" };
    }

    // 3. Call with retry — wrapped in try/catch for OllamaClient errors
    let tokenUsage: { prompt: number; completion: number } | null = null;

    try {
        const result = await callWithRetry<L3Output>(
            async () => {
                const response = await deps.ollama.chat(request, { signal: deps.signal });
                // Capture token usage from last response
                tokenUsage = {
                    prompt: response.prompt_eval_count ?? 0,
                    completion: response.eval_count ?? 0,
                };
                return response.message.content;
            },
            (raw) => validateL3Output(raw, post),
            config.maxRetries,
            deps.auditLogger,
            { postId: post.id, layer: "l3", cycleId: config.cycleId, model: config.model },
        );

        // 4. Build result based on retry outcome
        if (result.status === "success") {
            const shown = result.data.relevance >= config.relevanceThreshold;
            const finalStatus = shown ? "shown" : "filtered_l3";

            // 5. Write to DB. The L3 fields are a partial update (outside any
            // transaction — long LLM work has already finished). For the
            // shown-transition, Shell 15 requires the final_status flip AND
            // the feed_version bump to be atomic so `?since=<N>` sync stays
            // gap-free; we delegate that to markPostShownWithVersion, which
            // wraps both writes in one BEGIN IMMEDIATE tx.
            if (shown) {
                deps.db.updateFilterResult(post.id, {
                    l3_relevance: result.data.relevance,
                    l3_summary: result.data.summary,
                    l3_reason: result.data.reason,
                });
                deps.db.markPostShownWithVersion(post.id);
                // Mode "feed_only": enqueue download now that the post is confirmed
                // to be in the feed. Non-blocking; failures leave the remote URL as fallback.
                if (deps.mediaQueue?.getMode() === "feed_only") {
                    deps.mediaQueue.enqueue(post);
                }
            } else {
                deps.db.updateFilterResult(post.id, {
                    l3_relevance: result.data.relevance,
                    l3_summary: result.data.summary,
                    l3_reason: result.data.reason,
                    final_status: finalStatus,
                });
            }

            return {
                post,
                status: "scored",
                l3Output: result.data,
                l2Output: l2Post.l2Output,
                shown,
                issues: result.issues,
                attempts: result.attempts,
                tokenUsage,
                error: null,
            };
        } else {
            // Validation failed
            deps.db.updateFilterResult(post.id, {
                final_status: "unprocessed",
            });
            deps.db.incrementFailureCount(post.id);

            return {
                post,
                status: "failed",
                l3Output: null,
                l2Output: l2Post.l2Output,
                shown: false,
                issues: [],
                attempts: result.attempts,
                tokenUsage,
                error: result.error,
            };
        }
    } catch (err) {
        // OllamaClient errors (timeout, connection, HTTP, parse)
        const errorMessage = err instanceof Error ? err.message : String(err);
        const errorName = err instanceof Error ? err.name : "UnknownError";

        deps.auditLogger.log("system", "l3_transport_error", post.id, {
            cycleId: config.cycleId,
            model: config.model,
            error: errorMessage,
            errorName,
        });

        deps.db.updateFilterResult(post.id, {
            final_status: "unprocessed",
        });
        deps.db.incrementFailureCount(post.id);

        return {
            post,
            status: "failed",
            l3Output: null,
            l2Output: l2Post.l2Output,
            shown: false,
            issues: [],
            attempts: 1,
            tokenUsage,
            error: errorMessage,
        };
    }
}

// ═══════════════════════════════════════════════════════════════
// Main Entry Point: processL3()
// ═══════════════════════════════════════════════════════════════

/**
 * Process all L2-passed posts through L3 relevance scoring.
 *
 * HORIZONTAL BATCHING: All posts are processed sequentially through L3.
 * After ALL posts are done, the L3 model is unloaded from VRAM.
 *
 * TB-14: Sequential processing — one post at a time, never parallel.
 */
export async function processL3(
    posts: L2PassedPost[],
    interests: InterestsConfig,
    config: L3ProcessorConfig,
    deps: L3Dependencies,
): Promise<L3ProcessorResult> {
    const shown: L3PostResult[] = [];
    const belowThreshold: L3PostResult[] = [];
    const failed: L3PostResult[] = [];
    const stats = {
        total: posts.length,
        shown: 0,
        belowThreshold: 0,
        failed: 0,
        totalRetries: 0,
        totalTokensPrompt: 0,
        totalTokensCompletion: 0,
        avgRelevance: 0,
    };

    // Guard: empty input → no LLM calls, no unload
    if (posts.length === 0) {
        return { shown, belowThreshold, failed, stats };
    }

    // For calculating avgRelevance
    let relevanceSum = 0;
    let scoredCount = 0;

    // TB-14: Sequential processing — one post at a time
    // Shell 6: Build RAG context once per batch (profile is same for all posts)
    let ragProfile: InterestProfile | null = null;
    let ragEnabled = false;

    try {
        updateDecayWeights(deps.db);
        ragProfile = buildInterestProfile(deps.db);
        ragEnabled = ragProfile.confidence > RAG_CONFIDENCE_THRESHOLD;

        if (ragEnabled) {
            deps.auditLogger.log("system", "rag_context_enabled", config.cycleId, {
                confidence: ragProfile.confidence,
                total_positive: ragProfile.total_positive,
                total_negative: ragProfile.total_negative,
            });
        }
    } catch (err) {
        console.warn(`[rag] profile update failed: ${String(err)}`);
        ragEnabled = false;
    }

    for (const l2Post of posts) {
        // Shell 6: Build per-post RAG context (similar posts are post-specific)
        let ragContext: string | undefined;

        if (ragEnabled && ragProfile) {
            try {
                // Get post embedding for similarity search
                const embeddingRow = deps.db.getRawDatabase().prepare(
                    'SELECT vector FROM embeddings WHERE post_id = ?'
                ).get(l2Post.post.id) as { vector: Buffer } | undefined;

                if (embeddingRow) {
                    const queryVector = deserializeVector(embeddingRow.vector);
                    const similarPosts = findSimilarPosts(queryVector, deps.db, 5);

                    // Fetch summaries for similar posts from filter_results
                    const postSummaries = new Map<string, string>();
                    for (const sp of similarPosts) {
                        const fr = deps.db.getFilterResult(sp.post_id);
                        if (fr?.l3_summary) {
                            postSummaries.set(sp.post_id, fr.l3_summary);
                        }
                    }

                    ragContext = buildRAGContext(ragProfile, similarPosts, postSummaries);
                }
            } catch {
                // RAG failure for one post should not break the pipeline
                ragContext = undefined;
            }
        }

        const result = await processOneL3(l2Post, interests, config, deps, ragContext);

        // Accumulate retries
        stats.totalRetries += result.attempts - 1;

        // Accumulate token usage
        if (result.tokenUsage) {
            stats.totalTokensPrompt += result.tokenUsage.prompt;
            stats.totalTokensCompletion += result.tokenUsage.completion;
        }

        // Route result
        if (result.status === "failed") {
            failed.push(result);
            stats.failed++;
        } else if (result.shown) {
            shown.push(result);
            stats.shown++;
            relevanceSum += result.l3Output!.relevance;
            scoredCount++;
        } else {
            belowThreshold.push(result);
            stats.belowThreshold++;
            relevanceSum += result.l3Output!.relevance;
            scoredCount++;
        }
    }

    // Calculate average relevance for scored posts
    stats.avgRelevance = scoredCount > 0 ? relevanceSum / scoredCount : 0;

    // VRAM management: unload L3 model after ALL posts processed
    await deps.ollama.unloadModel(config.model, { signal: deps.signal });
    deps.auditLogger.log("system", "model_unloaded", config.model, {
        layer: "l3",
        postsProcessed: posts.length,
    });

    // Log L3 completion
    deps.auditLogger.log("system", "l3_process_complete", config.cycleId, {
        total: stats.total,
        shown: stats.shown,
        belowThreshold: stats.belowThreshold,
        failed: stats.failed,
        avgRelevance: stats.avgRelevance,
    });

    return { shown, belowThreshold, failed, stats };
}
