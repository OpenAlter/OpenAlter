// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 8 — Pipeline Orchestrator
 *
 * Top-level cycle orchestration: L1 → L2 → L3 pipeline with
 * VRAM management, error handling, and metrics collection.
 *
 * Implements:
 * - specs/shell2-scope-module8-pipeline-orchestrator.md
 * - TB-17: Wiring-only — delegates all enforcement to downstream modules
 * - TB-18: Unique cycle ID for auditable trail
 * - TB-19: Never reads raw post content (delegates to Modules 4/6/7)
 *
 * @module pipeline
 */

import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { MediaDownloadQueue } from "../media/queue.js";
import type { OllamaClient } from "../llm/ollama_client.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { InterestsConfig } from "../llm/sanitizer.js";
import type { OperatorConfig, FiltersConfig } from "../config/schemas.js";
import { ValuesEngine } from "../values/engine.js";
import { buildScrapeCommand, persistComments } from "../engagement/comment_scraper.js";
import type { CommentScrapeConfig } from "../engagement/comment_scraper.js";
import type { L1Config, L1FilterResult, L1PostResult } from "./l1_filter.js";
import type {
    L2ProcessorConfig,
    L2ProcessorResult,
    L2PostResult,
} from "./l2_processor.js";
import type {
    L3ProcessorConfig,
    L3ProcessorResult,
    L2PassedPost,
} from "./l3_processor.js";
import { filterL1 } from "./l1_filter.js";
import { processL2 } from "./l2_processor.js";
import { processL3 } from "./l3_processor.js";
import { detectAnomalies } from "./anomaly_detector.js";
import type { Anomaly, AnomalyInput } from "./anomaly_detector.js";
import type { CycleMetrics, PostWithResult } from "../storage/database.js";

// ═══════════════════════════════════════════════════════════════
// TypeScript Interfaces
// ═══════════════════════════════════════════════════════════════

/** Aggregated pipeline configuration for a single cycle */
export interface PipelineConfig {
    /** L1 filter config */
    l1: L1Config;
    /** L2 processor config */
    l2: L2ProcessorConfig;
    /** L3 processor config */
    l3: L3ProcessorConfig;
    /** L3 interests config (from filters.yaml layer3.interests) */
    interests: InterestsConfig;
    /** Delay in ms between L2 model unload and L3 model load (default 2000) */
    modelSwapDelayMs: number;
    /** Max failures before post is permanently marked (default 3) */
    maxFailuresBeforePermanent: number;
    /** Unique cycle identifier */
    cycleId: string;
    /** Shell 8: Pre-compiled values fragments */
    valuesL2Fragment: string;
    valuesL3Fragment: string;
    /** Shell 13: Engagement config (optional — null/undefined = disabled) */
    engagement?: {
        enabled: boolean;
        threshold: number;
    };
}

/** Dependencies injected into the pipeline */
export interface PipelineDependencies {
    /** OllamaClient — for unloadModel() calls */
    ollama: OllamaClient;
    /** DatabaseManager — for all DB operations */
    db: DatabaseManager;
    /** AuditLogger — for cycle-level audit logging */
    auditLogger: AuditLogger;
    /** Optional callback to send IPC command to active scraper session */
    sendCommand?: (data: string) => void;
    /** Optional media download queue. Mode is read from queue.cfg; orchestrator only enqueues. */
    mediaQueue?: MediaDownloadQueue;
    /**
     * Optional cycle-level abort signal. When the scheduler's cycle timeout
     * fires, this signal aborts in-flight ollama calls so they don't keep
     * running into the next cycle. Stage modules forward this signal into
     * their ollama.chat / ollama.embed / ollama.unloadModel calls.
     */
    signal?: AbortSignal;
}

/** Result of a single pipeline cycle */
export interface CycleResult {
    /** Unique cycle identifier */
    cycleId: string;
    /** Whether the cycle completed successfully */
    success: boolean;
    /** Error message if cycle failed */
    error: string | null;
    /** Stage that failed (null if success) */
    failedStage: "l1" | "l2" | "l3" | null;
    /** L1 filter result (null if L1 failed) */
    l1Result: L1FilterResult | null;
    /** L2 processor result (null if L2 not reached or failed) */
    l2Result: L2ProcessorResult | null;
    /** L3 processor result (null if L3 not reached or failed) */
    l3Result: L3ProcessorResult | null;
    /** Aggregate cycle statistics */
    stats: CycleStats;
    /** Number of posts marked as failed_permanently this cycle */
    poisonPillCount: number;
    /** Anomalies detected in this cycle */
    anomalies: Anomaly[];
}

/** Aggregate statistics for a single cycle */
export interface CycleStats {
    /** Total input posts */
    totalPosts: number;
    /** Posts that passed L1 */
    passedL1: number;
    /** Posts that passed L2 (category in PASS set) */
    passedL2: number;
    /** Posts shown on dashboard (L3 relevance >= threshold) */
    finalShown: number;
    /** Posts below L3 threshold */
    belowThreshold: number;
    /** Posts filtered at L1 */
    filteredL1: number;
    /** Posts filtered at L2 (spam/junk categories) */
    filteredL2: number;
    /** Posts that failed processing (L2 or L3) */
    failedCount: number;
    /** Posts permanently failed this cycle */
    failedPermanentlyCount: number;
    /** Total processing time in ms */
    processingTimeMs: number;
    /** Total prompt tokens used */
    totalTokensPrompt: number;
    /** Total completion tokens used */
    totalTokensCompletion: number;
    /** Average L2 confidence (null if no posts categorized) */
    l2AvgConfidence: number | null;
    /** Average L3 relevance (null if no posts scored) */
    l3AvgRelevance: number | null;
}

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

/** Simple delay helper. */
function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Transform CycleStats + L2/L3 results → AnomalyInput.
 * Computes l2LowConfidencePct from L2 per-post results and
 * retryCount from L2+L3 processor stats.
 */
function buildAnomalyInput(
    stats: CycleStats,
    l2Result: L2ProcessorResult | null,
    l3Result: L3ProcessorResult | null,
): AnomalyInput {
    // Compute l2LowConfidencePct from L2 per-post results
    let l2LowConfidencePct: number | null = null;
    if (l2Result) {
        const categorized = [...l2Result.passed, ...l2Result.filtered];
        if (categorized.length > 0) {
            const lowCount = categorized.filter(
                (r: L2PostResult) =>
                    r.l2Output !== null && r.l2Output.confidence < 0.5,
            ).length;
            l2LowConfidencePct = lowCount / categorized.length;
        }
    }

    // Compute retryCount from L2 + L3 processor stats
    const retryCount =
        (l2Result?.stats.totalRetries ?? 0) +
        (l3Result?.stats.totalRetries ?? 0);

    return {
        totalPosts: stats.totalPosts,
        finalShown: stats.finalShown,
        unprocessedCount: stats.failedCount,
        retryCount,
        l2AvgConfidence: stats.l2AvgConfidence,
        l3AvgRelevance: stats.l3AvgRelevance,
        l2LowConfidencePct,
        poisonPillCount: stats.failedPermanentlyCount,
    };
}

/**
 * Transform CycleMetrics DB row → AnomalyInput.
 * For converting history from DB.
 * Note: l2LowConfidencePct is always null for historical cycles
 * (not stored in cycle_metrics table).
 */
function cycleMetricsToAnomalyInput(m: CycleMetrics): AnomalyInput {
    return {
        totalPosts: m.total_scraped,
        finalShown: m.final_shown,
        unprocessedCount: m.unprocessed_count,
        retryCount: m.retry_count,
        l2AvgConfidence: m.l2_avg_confidence,
        l3AvgRelevance: m.l3_avg_relevance,
        l2LowConfidencePct: null, // Historical per-post data not available from cycle_metrics
        poisonPillCount: m.failed_permanently_count,
    };
}

/**
 * Reconstruct a NormalizedPost from a DB row (PostWithResult).
 * Used by the retry path to feed stuck posts back into L2 without re-scraping.
 * Retryables bypass the scraper → Zod path entirely, so their DB row is the source.
 */
function storedPostToNormalized(row: PostWithResult): NormalizedPost {
    const media = row.media_json ? (JSON.parse(row.media_json) as NormalizedPost["media"]) : undefined;
    const metrics: NormalizedPost["metrics"] = {};
    if (row.metrics_likes !== null) metrics.likes = row.metrics_likes;
    if (row.metrics_reposts !== null) metrics.reposts = row.metrics_reposts;
    if (row.metrics_replies !== null) metrics.replies = row.metrics_replies;

    return {
        id: row.id,
        platform: row.platform as NormalizedPost["platform"],
        author: { handle: row.author_handle, displayName: row.author_display_name },
        content: {
            text: row.content_text,
            ...(row.content_lang ? { lang: row.content_lang } : {}),
        },
        ...(media && media.length > 0 ? { media } : {}),
        ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
        timestamps: { created: row.created_at, scraped: row.scraped_at },
        raw_url: row.raw_url,
    };
}

/**
 * Compute average L2 confidence from passed + filtered posts.
 * Returns null if no successfully categorized posts exist.
 *
 * DEVIATION: This helper is not explicitly defined in the spec
 * but is referenced in cycle metrics computation.
 */
function computeL2AvgConfidence(l2Result: L2ProcessorResult): number | null {
    const categorized = [...l2Result.passed, ...l2Result.filtered];
    if (categorized.length === 0) return null;

    const sum = categorized.reduce(
        (acc, r) => acc + (r.l2Output?.confidence ?? 0),
        0,
    );
    return sum / categorized.length;
}

/**
 * Build partial CycleStats from whatever data is available.
 * Used in the catch block when the cycle fails partway through.
 */
function buildPartialStats(
    totalPosts: number,
    l1Result: L1FilterResult | null,
    l2Result: L2ProcessorResult | null,
    l3Result: L3ProcessorResult | null,
    startTime: number,
): CycleStats {
    return {
        totalPosts,
        passedL1: l1Result?.passed.length ?? 0,
        passedL2: l2Result?.passed.length ?? 0,
        finalShown: l3Result?.shown.length ?? 0,
        belowThreshold: l3Result?.belowThreshold.length ?? 0,
        filteredL1: l1Result?.filtered.length ?? 0,
        filteredL2: l2Result?.filtered.length ?? 0,
        failedCount:
            (l2Result?.failed.length ?? 0) + (l3Result?.failed.length ?? 0),
        failedPermanentlyCount: 0,
        processingTimeMs: Date.now() - startTime,
        totalTokensPrompt:
            (l2Result?.stats.totalTokensPrompt ?? 0) +
            (l3Result?.stats.totalTokensPrompt ?? 0),
        totalTokensCompletion:
            (l2Result?.stats.totalTokensCompletion ?? 0) +
            (l3Result?.stats.totalTokensCompletion ?? 0),
        l2AvgConfidence: l2Result ? computeL2AvgConfidence(l2Result) : null,
        l3AvgRelevance: l3Result?.stats.avgRelevance ?? null,
    };
}

// ═══════════════════════════════════════════════════════════════
// buildPipelineConfig
// ═══════════════════════════════════════════════════════════════

/**
 * Assemble typed PipelineConfig from raw operator and filter configs.
 *
 * Maps snake_case YAML schema fields → camelCase TypeScript config fields.
 */
export function buildPipelineConfig(
    operatorConfig: OperatorConfig,
    filtersConfig: FiltersConfig,
    cycleId: string,
    useStructuredOutputs: boolean,
    valuesEngine?: ValuesEngine,
): PipelineConfig {
    const l1: L1Config = {
        mutedAccounts: filtersConfig.layer1.muted_accounts,
        mutedKeywords: filtersConfig.layer1.muted_keywords,
        dedupThreshold: filtersConfig.layer1.dedup_threshold,
        dedupWindowDays: filtersConfig.layer1.dedup_window_days,
        languageDetection: filtersConfig.layer1.language_detection,
        allowedLanguages: filtersConfig.layer1.allowed_languages,
        embeddingModel: operatorConfig.models.embedding,
    };

    // Shell 8: Get values fragments from engine (empty string if no values)
    const valuesL2Fragment = valuesEngine?.getL2Fragment() ?? '';
    const valuesL3Fragment = valuesEngine?.getL3Fragment() ?? '';

    const l2: L2ProcessorConfig = {
        model: operatorConfig.models.l2,
        truncateLimit: filtersConfig.layer2.truncate_limit,
        maxOutputTokens: filtersConfig.layer2.max_output_tokens,
        maxRetries: 2, // PoC hardcoded default
        useStructuredOutputs,
        cycleId,
        valuesL2Fragment,
    };

    const l3: L3ProcessorConfig = {
        model: operatorConfig.models.l3,
        truncateLimit: filtersConfig.layer3.truncate_limit,
        maxOutputTokens: filtersConfig.layer3.max_output_tokens,
        maxRetries: 2, // PoC hardcoded default
        useStructuredOutputs,
        relevanceThreshold: filtersConfig.layer3.relevance_threshold,
        cycleId,
        valuesL3Fragment,
    };

    const interests: InterestsConfig = filtersConfig.layer3.interests as InterestsConfig;

    return {
        l1,
        l2,
        l3,
        interests,
        modelSwapDelayMs: 2000, // PoC hardcoded default
        maxFailuresBeforePermanent: 3, // PoC hardcoded default
        cycleId,
        valuesL2Fragment,
        valuesL3Fragment,
        // Shell 13: engagement config
        engagement: operatorConfig.engagement?.enabled
            ? {
                enabled: true,
                threshold: operatorConfig.engagement.threshold,
            }
            : undefined,
    };
}

// ═══════════════════════════════════════════════════════════════
// runCycle — Main Pipeline Entry Point
// ═══════════════════════════════════════════════════════════════

/**
 * Execute a single pipeline cycle: L1 → L2 → L3.
 *
 * NEVER throws. Always returns a CycleResult, even on failure.
 *
 * 16-step lifecycle:
 * 1. Audit log cycle_start
 * 2. Start timing
 * 3. Insert posts into DB (INSERT OR IGNORE)
 * 4. Insert initial filter_results for all posts
 * 5. Run L1 filtering
 * 6. Update filter_results for L1 results
 * 7. Unload embedding model
 * 8. Early exit if no posts passed L1
 * 9. Run L2 processing
 * 10. VRAM swap delay (if L2 model ≠ L3 model)
 * 11. Transform L2→L3 input
 * 12. Run L3 processing
 * 13. Poison pill check
 * 14. Compute final stats
 * 15. Insert cycle metrics
 * 16. Audit log cycle_complete
 */
export async function runCycle(
    posts: NormalizedPost[],
    config: PipelineConfig,
    deps: PipelineDependencies,
    options?: { signal?: AbortSignal },
): Promise<CycleResult> {
    // Make the signal available to stage modules via deps.
    if (options?.signal) {
        deps = { ...deps, signal: options.signal };
    }
    const startTime = Date.now();
    let l1Result: L1FilterResult | null = null;
    let l2Result: L2ProcessorResult | null = null;
    let l3Result: L3ProcessorResult | null = null;
    let poisonPillCount = 0;
    let totalForCycle = posts.length;

    try {
        // ── Step 1: Audit log cycle_start ──────────────────
        deps.auditLogger.log("system", "cycle_start", config.cycleId, {
            totalPosts: posts.length,
        });

        // ── Step 3-4: DB initialization ───────────────────
        // Insert posts (INSERT OR IGNORE — duplicate IDs silently skipped)
        for (const post of posts) {
            deps.db.insertPost(post);
            // Mode "all": enqueue media download for every scraped post, regardless
            // of whether it passes filters. Non-blocking; failures don't affect the post.
            if (deps.mediaQueue?.getMode() === "all") {
                deps.mediaQueue.enqueue(post);
            }
        }

        // filter_results.post_id is PK — one result per post, ever.
        // Scraper has no dedup, so re-scraped posts must be skipped here
        // (INSERT OR IGNORE keeps the prior cycle's verdict intact).
        const newPosts: NormalizedPost[] = [];
        for (const post of posts) {
            const inserted = deps.db.insertFilterResult({
                post_id: post.id,
                cycle_id: config.cycleId,
                l1_passed: 0,
                l1_reason: null,
                l2_category: null,
                l2_sentiment: null,
                l2_confidence: null,
                l3_relevance: null,
                l3_summary: null,
                l3_reason: null,
                final_status: "unprocessed",
                failure_count: 0,
            });
            if (inserted) newPosts.push(post);
        }
        totalForCycle = newPosts.length;

        // ── Step 5: L1 Filtering ──────────────────────────
        l1Result = await filterL1(newPosts, config.l1, {
            db: deps.db,
            ollama: deps.ollama,
            auditLogger: deps.auditLogger,
            signal: deps.signal,
        });

        // ── Step 6: Update filter_results for L1 ─────────
        // Mark passed posts
        for (const passedPost of l1Result.passed) {
            deps.db.updateFilterResult(passedPost.post.id, {
                l1_passed: 1,
                final_status: "pending_l2",
            });
        }

        // Mark filtered posts
        for (const filteredPost of l1Result.filtered) {
            deps.db.updateFilterResult(filteredPost.post.id, {
                l1_passed: 0,
                l1_reason: filteredPost.reason,
                final_status: "filtered_l1",
            });
        }

        // Shell 10: Log L1 rejections to quarantine_log
        for (const filteredPost of l1Result.filtered) {
            const reasonMap: Record<string, string> = {
                blocklist_account: 'blocklist_account',
                blocklist_keyword: 'blocklist_keyword',
                language: 'language',
                dedup: 'dedup',
            };
            const reason = reasonMap[filteredPost.reason ?? ''] ?? filteredPost.reason ?? 'unknown';
            let detail: string | undefined;
            if (filteredPost.reason === 'dedup' && filteredPost.similarPostId) {
                detail = `Similar to ${filteredPost.similarPostId} (${(filteredPost.similarity ?? 0).toFixed(3)})`;
            } else if (filteredPost.reason === 'language' && filteredPost.detectedLang) {
                detail = `Detected language: ${filteredPost.detectedLang}`;
            } else if (filteredPost.reason === 'blocklist_keyword') {
                detail = 'Matched muted keyword';
            } else if (filteredPost.reason === 'blocklist_account') {
                detail = `Muted account: ${filteredPost.post.author.handle}`;
            }
            try {
                deps.db.insertQuarantine(filteredPost.post.id, 'L1', reason, detail);
            } catch {
                // Quarantine logging must not break the pipeline
            }
        }

        // ── Step 7: Unload embedding model ────────────────
        await deps.ollama.unloadModel(config.l1.embeddingModel, { signal: deps.signal });

        // ── Step 8a: Fetch retryables (stuck L2/L3 failures from prior cycles) ──
        // Already passed L1 (l1_passed=1) — bypass L1 and INSERT entirely.
        // L1 is deterministic w.r.t. embedding + policy, re-running it is pure overhead.
        const retryableRows = deps.db.getRetryablePosts(config.maxFailuresBeforePermanent);
        const retryableL1Results: L1PostResult[] = retryableRows.map((row) => ({
            post: storedPostToNormalized(row),
            passed: true,
            reason: null,
        }));

        if (retryableRows.length > 0) {
            deps.auditLogger.log("system", "retry_attempt", config.cycleId, {
                retry_count: retryableRows.length,
                max_failures: config.maxFailuresBeforePermanent,
            });
        }

        // ── Step 8b: Early exit if no posts to process ────
        if (l1Result.passed.length === 0 && retryableL1Results.length === 0) {
            const stats = buildPartialStats(
                totalForCycle,
                l1Result,
                null,
                null,
                startTime,
            );

            // Write cycle metrics
            deps.db.insertCycleMetrics({
                cycle_id: config.cycleId,
                total_scraped: stats.totalPosts,
                passed_l1: stats.passedL1,
                passed_l2: 0,
                passed_l3: 0,
                final_shown: 0,
                unprocessed_count: 0,
                failed_permanently_count: 0,
                retry_count: 0,
                validation_failure_count: 0,
                l2_avg_confidence: null,
                l3_avg_relevance: null,
                processing_time_ms: stats.processingTimeMs,
            });

            deps.auditLogger.log(
                "system",
                "cycle_complete",
                config.cycleId,
                { totalPosts: totalForCycle, earlyExit: true, reason: "no_l1_passed" },
            );

            return {
                cycleId: config.cycleId,
                success: true,
                error: null,
                failedStage: null,
                l1Result,
                l2Result: null,
                l3Result: null,
                stats,
                poisonPillCount: 0,
                anomalies: [],
            };
        }

        // ── Step 9: L2 Processing ─────────────────────────
        // Merge newly L1-passed posts with retryables. Both arrive as L1PostResult[].
        const l2Input = [...l1Result.passed, ...retryableL1Results];
        l2Result = await processL2(l2Input, config.l2, {
            ollama: deps.ollama,
            db: deps.db,
            auditLogger: deps.auditLogger,
            signal: deps.signal,
        });

        // ── Step 10: VRAM swap delay ──────────────────────
        // Only delay when L2 and L3 use different models
        if (config.l2.model !== config.l3.model) {
            await delay(config.modelSwapDelayMs);
        }

        // Shell 10: Log L2 rejections to quarantine_log
        for (const filteredPost of l2Result.filtered) {
            try {
                deps.db.insertQuarantine(
                    filteredPost.post.id,
                    'L2',
                    filteredPost.l2Output?.category ?? 'filtered_l2',
                    `Category: ${filteredPost.l2Output?.category ?? 'unknown'}, Confidence: ${(filteredPost.l2Output?.confidence ?? 0).toFixed(2)}`,
                    {
                        l2_category: filteredPost.l2Output?.category,
                        l2_relevance: filteredPost.l2Output?.confidence,
                    },
                );
            } catch {
                // Quarantine logging must not break the pipeline
            }
        }

        // ── Step 11: L2 → L3 transformation ──────────────
        const l3Input: L2PassedPost[] = l2Result.passed.map((r) => ({
            post: r.post,
            l2Output: r.l2Output!,
        }));

        // ── Step 12: L3 Processing ────────────────────────
        l3Result = await processL3(l3Input, config.interests, config.l3, {
            ollama: deps.ollama,
            db: deps.db,
            auditLogger: deps.auditLogger,
            mediaQueue: deps.mediaQueue,
            signal: deps.signal,
        });

        // Shell 10: Log L3 rejections to quarantine_log
        for (const btPost of l3Result.belowThreshold) {
            try {
                deps.db.insertQuarantine(
                    btPost.post.id,
                    'L3',
                    'below_threshold',
                    `Relevance: ${(btPost.l3Output?.relevance ?? 0).toFixed(2)}, Threshold: ${config.l3.relevanceThreshold}`,
                    {
                        l3_relevance: btPost.l3Output?.relevance,
                        l3_summary: btPost.l3Output?.summary,
                        l2_category: btPost.l2Output?.category,
                    },
                );
            } catch {
                // Quarantine logging must not break the pipeline
            }
        }

        // ── Step 12b: Comment scraping (Shell 13) ─────────
        if (config.engagement?.enabled && l3Result.shown.length > 0 && deps.sendCommand) {
            const scrapeCmd = buildScrapeCommand(l3Result.shown, {
                threshold: config.engagement.threshold,
                maxPerPost: 20,
                maxPostsPerBatch: 5,
            });
            if (scrapeCmd) {
                try {
                    deps.sendCommand(JSON.stringify(scrapeCmd) + '\n');
                } catch (err) {
                    // Non-fatal: log warning, continue cycle
                    deps.auditLogger.log(
                        'system',
                        'engagement.scrape_comments_failed',
                        config.cycleId,
                        { error: (err as Error).message },
                    );
                }
            }
        }

        // ── Step 13: Poison pill check ────────────────────
        // Layer-specific audit events so anomaly_detector and dashboards can
        // distinguish L2 vs L3 systematic failures.
        const l2FailedIds = new Set((l2Result.failed ?? []).map((r) => r.post.id));
        const l3FailedIds = new Set((l3Result.failed ?? []).map((r) => r.post.id));
        for (const postId of [...l2FailedIds, ...l3FailedIds]) {
            const row = deps.db.getFilterResult(postId);
            if (
                row &&
                row.failure_count !== undefined &&
                row.failure_count >= config.maxFailuresBeforePermanent
            ) {
                deps.db.updateFilterResult(postId, {
                    final_status: "failed_permanently",
                });
                const layer = l2FailedIds.has(postId) ? "l2" : "l3";
                const action = layer === "l2" ? "l2_poison_pill_dropped" : "l3_poison_pill_dropped";
                deps.auditLogger.log(
                    "system",
                    action,
                    postId,
                    {
                        cycleId: config.cycleId,
                        layer,
                        failureCount: row.failure_count,
                        maxAllowed: config.maxFailuresBeforePermanent,
                        model: layer === "l2" ? config.l2.model : config.l3.model,
                    },
                );
                poisonPillCount++;
            }
        }

        // ── Step 14: Compute final stats ──────────────────
        const stats: CycleStats = {
            totalPosts: totalForCycle,
            passedL1: l1Result.passed.length,
            passedL2: l2Result.passed.length,
            finalShown: l3Result.shown.length,
            belowThreshold: l3Result.belowThreshold.length,
            filteredL1: l1Result.filtered.length,
            filteredL2: l2Result.filtered.length,
            failedCount: l2Result.failed.length + l3Result.failed.length,
            failedPermanentlyCount: poisonPillCount,
            processingTimeMs: Date.now() - startTime,
            totalTokensPrompt:
                l2Result.stats.totalTokensPrompt +
                l3Result.stats.totalTokensPrompt,
            totalTokensCompletion:
                l2Result.stats.totalTokensCompletion +
                l3Result.stats.totalTokensCompletion,
            l2AvgConfidence: computeL2AvgConfidence(l2Result),
            l3AvgRelevance:
                l3Result.stats.avgRelevance > 0
                    ? l3Result.stats.avgRelevance
                    : null,
        };

        // ── Step 15: Insert cycle metrics ─────────────────
        deps.db.insertCycleMetrics({
            cycle_id: config.cycleId,
            total_scraped: stats.totalPosts,
            passed_l1: stats.passedL1,
            passed_l2: stats.passedL2,
            passed_l3: stats.finalShown + stats.belowThreshold,
            final_shown: stats.finalShown,
            unprocessed_count:
                l2Result.failed.length + l3Result.failed.length,
            failed_permanently_count: poisonPillCount,
            retry_count:
                l2Result.stats.totalRetries + l3Result.stats.totalRetries,
            validation_failure_count: 0,
            l2_avg_confidence: stats.l2AvgConfidence,
            l3_avg_relevance: stats.l3AvgRelevance,
            processing_time_ms: stats.processingTimeMs,
        });

        // ── Step 16: Anomaly detection ─────────────────────
        let anomalies: Anomaly[] = [];
        try {
            const currentInput = buildAnomalyInput(stats, l2Result, l3Result);
            const historyRows = deps.db.getRecentCycleMetrics(20);
            const historyInputs = historyRows.map(cycleMetricsToAnomalyInput);
            anomalies = detectAnomalies(currentInput, historyInputs);

            // ── Step 17: Log anomalies ────────────────────────
            for (const anomaly of anomalies) {
                deps.auditLogger.log("system", "anomaly_detected", config.cycleId, {
                    type: anomaly.type,
                    severity: anomaly.severity,
                    currentValue: anomaly.currentValue,
                    historicalMean: anomaly.historicalMean,
                    historicalStdDev: anomaly.historicalStdDev,
                    message: anomaly.message,
                });
            }
        } catch {
            // Anomaly detection failure MUST NOT break the cycle
            // anomalies stays as []
        }

        // ── Step 18: Audit log cycle_complete ─────────────
        deps.auditLogger.log("system", "cycle_complete", config.cycleId, {
            totalPosts: totalForCycle,
            passedL1: stats.passedL1,
            passedL2: stats.passedL2,
            finalShown: stats.finalShown,
            processingTimeMs: stats.processingTimeMs,
            poisonPillCount,
            anomalyCount: anomalies.length,
        });

        return {
            cycleId: config.cycleId,
            success: true,
            error: null,
            failedStage: null,
            l1Result,
            l2Result,
            l3Result,
            stats,
            poisonPillCount,
            anomalies,
        };
    } catch (err) {
        // ── Error handling ────────────────────────────────
        const errorMessage = err instanceof Error ? err.message : String(err);

        // Determine which stage failed
        let failedStage: "l1" | "l2" | "l3" | null = null;
        if (l1Result === null) {
            failedStage = "l1";
        } else if (l2Result === null) {
            failedStage = "l2";
        } else {
            failedStage = "l3";
        }

        // Audit log cycle_error
        deps.auditLogger.log("system", "cycle_error", config.cycleId, {
            error: errorMessage,
            failedStage,
            totalPosts: totalForCycle,
        });

        // Build partial stats from whatever data is available
        const stats = buildPartialStats(
            totalForCycle,
            l1Result,
            l2Result,
            l3Result,
            startTime,
        );

        // Attempt to write partial metrics (nested try/catch)
        try {
            deps.db.insertCycleMetrics({
                cycle_id: config.cycleId,
                total_scraped: stats.totalPosts,
                passed_l1: stats.passedL1,
                passed_l2: stats.passedL2,
                passed_l3: stats.finalShown + stats.belowThreshold,
                final_shown: stats.finalShown,
                unprocessed_count: stats.failedCount,
                failed_permanently_count: stats.failedPermanentlyCount,
                retry_count: 0,
                validation_failure_count: 0,
                l2_avg_confidence: stats.l2AvgConfidence,
                l3_avg_relevance: stats.l3AvgRelevance,
                processing_time_ms: stats.processingTimeMs,
            });
        } catch {
            // Metrics insert failed — already logged cycle_error above
        }

        return {
            cycleId: config.cycleId,
            success: false,
            error: errorMessage,
            failedStage,
            l1Result,
            l2Result,
            l3Result,
            stats,
            poisonPillCount,
            anomalies: [],
        };
    }
}
