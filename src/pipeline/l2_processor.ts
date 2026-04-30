// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 7 — L2 Processor
 *
 * L2 Categorizer — orchestrates per-post LLM classification.
 * Calls Module 4 (sanitizer) for prompt assembly, Module 3 (OllamaClient)
 * for LLM inference, Module 5 (validator) for output validation.
 *
 * Also contains shared infrastructure:
 * - supportsStructuredOutputs() — version detection
 * - callWithRetry() — generic retry logic
 *
 * Implements:
 * - specs/shell2-scope-module7-l2l3-processors.md (L2 section)
 * - trust-boundaries.md §9.3 (via Module 4 delegation — TB-13)
 * - TB-14: Sequential processing for prompt injection defense
 * - TB-15: No raw post content in audit log
 * - TB-16: Format override is transport-only change
 *
 * @module pipeline
 */

import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { OllamaClient } from "../llm/ollama_client.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type {
    L2Output,
    ValidationResult,
    SemanticIssue,
} from "../llm/output_validator.js";
import type { L2RequestConfig } from "../llm/sanitizer.js";
import type { L1PostResult } from "./l1_filter.js";
import { buildL2Request } from "../llm/sanitizer.js";
import { validateL2Output } from "../llm/output_validator.js";

// ═══════════════════════════════════════════════════════════════
// Structured Outputs Version Detection
// ═══════════════════════════════════════════════════════════════

/**
 * Detect whether Ollama supports Structured Outputs (≥ 0.5).
 *
 * Ollama version string format: "0.5.1", "0.4.7", "1.0.0"
 * If version is null (older Ollama without /api/version) → fallback to "json"
 * If version parse fails → fallback to "json" (conservative)
 */
export function supportsStructuredOutputs(version: string | null): boolean {
    if (version === null) return false;

    const parts = version.split(".");
    if (parts.length < 2) return false;

    const major = parseInt(parts[0], 10);
    const minor = parseInt(parts[1], 10);

    if (Number.isNaN(major) || Number.isNaN(minor)) return false;

    // major > 0 → definitely supports (1.0+)
    // major === 0 && minor >= 5 → Ollama 0.5+ supports
    return major > 0 || (major === 0 && minor >= 5);
}

// ═══════════════════════════════════════════════════════════════
// L2 PASS/FILTER CATEGORY MAPPING
// ═══════════════════════════════════════════════════════════════

/**
 * Categories that PASS L2 and proceed to L3.
 * Editable constant — not hardcoded in if/else.
 *
 * Content categories (informational, opinion, personal, humor).
 * These represent legitimate content worth scoring for relevance.
 */
export const L2_PASS_CATEGORIES: ReadonlySet<string> = new Set([
    "zprava",
    "analyza",
    "nazor",
    "osobni",
    "meme",
    "humor",
    "sarkasmus",
]);

/**
 * Categories that are FILTERED at L2 and do not proceed to L3.
 * These represent content that is inherently low-value or harmful.
 */
export const L2_FILTER_CATEGORIES: ReadonlySet<string> = new Set([
    "reklama",
    "rage-bait",
    "engagement-farming",
    "spam",
]);

// ═══════════════════════════════════════════════════════════════
// TypeScript Interfaces
// ═══════════════════════════════════════════════════════════════

/** Config for L2 processor — aggregates Module 4 config + retry + VRAM */
export interface L2ProcessorConfig {
    /** L2 model name (from filters.yaml layer2.model) */
    model: string;
    /** Max post text length before LLM (default 2000) */
    truncateLimit: number;
    /** Max LLM output tokens (num_predict, default 256) */
    maxOutputTokens: number;
    /** Max retry attempts on retryable validation failure (default 2 → 3 total) */
    maxRetries: number;
    /** Whether Ollama supports Structured Outputs (detected at startup) */
    useStructuredOutputs: boolean;
    /** Cycle ID for filter_results DB writes */
    cycleId: string;
    /** Shell 8: Values fragment for L2 system prompt (epistemic only). Empty string = no values. */
    valuesL2Fragment: string;
}

/** Dependencies injected into L2 processor */
export interface L2Dependencies {
    /** OllamaClient — for chat() and unloadModel() */
    ollama: OllamaClient;
    /** DatabaseManager — for updateFilterResult(), incrementFailureCount() */
    db: DatabaseManager;
    /** AuditLogger — for logging processing events */
    auditLogger: AuditLogger;
    /** Optional cycle-level abort signal forwarded into ollama calls. */
    signal?: AbortSignal;
}

/** Per-post L2 processing result */
export interface L2PostResult {
    /** Original post */
    post: NormalizedPost;
    /** L2 processing status */
    status: "categorized" | "failed";
    /** L2 output if successful */
    l2Output: L2Output | null;
    /** Whether post passes L2 (category in L2_PASS_CATEGORIES) */
    passed: boolean;
    /** Semantic issues from validator (even on success) */
    issues: SemanticIssue[];
    /** Number of LLM call attempts (1 = no retry) */
    attempts: number;
    /** Token usage from OllamaClient response */
    tokenUsage: { prompt: number; completion: number } | null;
    /** Error message if failed */
    error: string | null;
}

/** Aggregate result from processL2() */
export interface L2ProcessorResult {
    /** Posts that passed L2 (non-spam categories) */
    passed: L2PostResult[];
    /** Posts filtered at L2 (spam/junk categories) */
    filtered: L2PostResult[];
    /** Posts that failed processing (exhausted retries or non-retryable) */
    failed: L2PostResult[];
    /** Aggregate stats */
    stats: {
        total: number;
        passed: number;
        filtered: number;
        failed: number;
        totalRetries: number;
        totalTokensPrompt: number;
        totalTokensCompletion: number;
    };
}

// ═══════════════════════════════════════════════════════════════
// Generic Retry Logic (shared between L2 and L3)
// ═══════════════════════════════════════════════════════════════

/**
 * Call LLM with retry on retryable validation failures.
 *
 * IMPORTANT: This function does NOT catch errors thrown by chatFn()
 * (e.g., OllamaTimeoutError, OllamaConnectionError). Those propagate
 * to the caller (processOneL2/L3), which must handle them.
 *
 * Only VALIDATION failures trigger retry logic.
 *
 * @param chatFn - Async function that calls OllamaClient.chat() and returns raw content
 * @param validateFn - Validation function (from Module 5)
 * @param maxRetries - Max retries (0 = no retry, 2 = 3 total attempts)
 * @param auditLogger - For logging validation events
 * @param auditContext - Post ID and layer for audit entries
 */
/** Cap raw LLM response at 4KB in audit log to avoid bloating the table. */
const RAW_RESPONSE_LOG_CAP = 4096;
function truncateRaw(raw: string): string {
    return raw.length > RAW_RESPONSE_LOG_CAP
        ? raw.slice(0, RAW_RESPONSE_LOG_CAP) + `…[truncated ${raw.length - RAW_RESPONSE_LOG_CAP}B]`
        : raw;
}

export async function callWithRetry<T>(
    chatFn: () => Promise<string>,
    validateFn: (raw: string) => ValidationResult<T>,
    maxRetries: number,
    auditLogger: AuditLogger,
    auditContext: { postId: string; layer: "l2" | "l3"; cycleId: string; model: string },
): Promise<
    | { status: "success"; data: T; issues: SemanticIssue[]; attempts: number }
    | { status: "failed"; error: string; attempts: number; retryable: boolean }
> {
    const failureAction = auditContext.layer === "l2" ? "l2_validation_failure" : "l3_validation_failure";
    const terminalAction = auditContext.layer === "l2" ? "l2_validation_failed" : "l3_validation_failed";

    let lastError = "";
    let lastRaw = "";

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const rawContent = await chatFn();
        const result = validateFn(rawContent);

        if (result.valid) {
            // Log issues even on success (warnings) — TB-15: no raw post content
            if (result.issues.length > 0) {
                auditLogger.log("system", failureAction, auditContext.postId, {
                    issues: result.issues,
                    attempt,
                    severity: "warning",
                });
            }
            return {
                status: "success",
                data: result.data,
                issues: result.issues,
                attempts: attempt + 1,
            };
        }

        lastError = result.error;
        lastRaw = rawContent;

        // Non-retryable → immediate failure. Log terminal event with raw for diagnostics.
        if (!result.retryable) {
            auditLogger.log("system", terminalAction, auditContext.postId, {
                cycleId: auditContext.cycleId,
                model: auditContext.model,
                raw_response: truncateRaw(rawContent),
                error: result.error,
                attempt,
                retryable: false,
            });
            return {
                status: "failed",
                error: result.error,
                attempts: attempt + 1,
                retryable: false,
            };
        }

        // Log per-attempt retryable failure (lightweight — no raw content on intermediate retries)
        auditLogger.log("system", failureAction, auditContext.postId, {
            error: result.error,
            attempt,
            willRetry: attempt < maxRetries,
        });
    }

    // All retries exhausted — log terminal event with raw from the last failed attempt.
    auditLogger.log("system", terminalAction, auditContext.postId, {
        cycleId: auditContext.cycleId,
        model: auditContext.model,
        raw_response: truncateRaw(lastRaw),
        error: lastError,
        attempts: maxRetries + 1,
        retryable: true,
    });

    return {
        status: "failed",
        error: lastError,
        attempts: maxRetries + 1,
        retryable: true,
    };
}

// ═══════════════════════════════════════════════════════════════
// Per-Post L2 Processing (private)
// ═══════════════════════════════════════════════════════════════

/**
 * Process a single post through L2 categorization.
 *
 * TB-13: Uses buildL2Request() from Module 4 — NEVER constructs
 * OllamaChatRequest directly.
 * TB-16: Format override is transport-only (format field, not prompt).
 */
async function processOneL2(
    postResult: L1PostResult,
    config: L2ProcessorConfig,
    deps: L2Dependencies,
): Promise<L2PostResult> {
    const post = postResult.post;

    // 1. Build request via Module 4 (§9.3 enforcement — TB-13)
    const l2RequestConfig: L2RequestConfig = {
        model: config.model,
        truncateLimit: config.truncateLimit,
        maxOutputTokens: config.maxOutputTokens,
    };
    let request = buildL2Request(post, l2RequestConfig, config.valuesL2Fragment);

    // 2. Override format if Structured Outputs not supported (TB-16)
    if (!config.useStructuredOutputs) {
        request = { ...request, format: "json" };
    }

    // 3. Call with retry — wrapped in try/catch for OllamaClient errors
    let tokenUsage: { prompt: number; completion: number } | null = null;

    try {
        const result = await callWithRetry<L2Output>(
            async () => {
                const response = await deps.ollama.chat(request, { signal: deps.signal });
                // Capture token usage from last response
                tokenUsage = {
                    prompt: response.prompt_eval_count ?? 0,
                    completion: response.eval_count ?? 0,
                };
                return response.message.content;
            },
            (raw) => validateL2Output(raw, post),
            config.maxRetries,
            deps.auditLogger,
            { postId: post.id, layer: "l2", cycleId: config.cycleId, model: config.model },
        );

        // 4. Build result based on retry outcome
        if (result.status === "success") {
            const passed = L2_PASS_CATEGORIES.has(result.data.category);
            const finalStatus = passed ? "pending_l3" : "filtered_l2";

            // 5. Write to DB
            deps.db.updateFilterResult(post.id, {
                l2_category: result.data.category,
                l2_sentiment: result.data.sentiment,
                l2_confidence: result.data.confidence,
                final_status: finalStatus,
            });

            return {
                post,
                status: "categorized",
                l2Output: result.data,
                passed,
                issues: result.issues,
                attempts: result.attempts,
                tokenUsage,
                error: null,
            };
        } else {
            // Validation failed (retries exhausted or non-retryable)
            deps.db.updateFilterResult(post.id, {
                final_status: "unprocessed",
            });
            deps.db.incrementFailureCount(post.id);

            return {
                post,
                status: "failed",
                l2Output: null,
                passed: false,
                issues: [],
                attempts: result.attempts,
                tokenUsage,
                error: result.error,
            };
        }
    } catch (err) {
        // OllamaClient errors (timeout, connection, HTTP, parse)
        // These are NOT caught by callWithRetry — they propagate here
        const errorMessage = err instanceof Error ? err.message : String(err);
        const errorName = err instanceof Error ? err.name : "UnknownError";

        deps.auditLogger.log("system", "l2_transport_error", post.id, {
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
            l2Output: null,
            passed: false,
            issues: [],
            attempts: 1,
            tokenUsage,
            error: errorMessage,
        };
    }
}

// ═══════════════════════════════════════════════════════════════
// Main Entry Point: processL2()
// ═══════════════════════════════════════════════════════════════

/**
 * Process all L1-passed posts through L2 categorization.
 *
 * HORIZONTAL BATCHING: All posts are processed sequentially through L2.
 * After ALL posts are done, the L2 model is unloaded from VRAM.
 *
 * TB-14: Sequential processing — one post at a time, never parallel.
 */
export async function processL2(
    posts: L1PostResult[],
    config: L2ProcessorConfig,
    deps: L2Dependencies,
): Promise<L2ProcessorResult> {
    const passed: L2PostResult[] = [];
    const filtered: L2PostResult[] = [];
    const failed: L2PostResult[] = [];
    const stats = {
        total: posts.length,
        passed: 0,
        filtered: 0,
        failed: 0,
        totalRetries: 0,
        totalTokensPrompt: 0,
        totalTokensCompletion: 0,
    };

    // Guard: empty input → no LLM calls, no unload
    if (posts.length === 0) {
        return { passed, filtered, failed, stats };
    }

    // TB-14: Sequential processing — one post at a time
    for (const postResult of posts) {
        const result = await processOneL2(postResult, config, deps);

        // Accumulate retries (attempts - 1 = retries for that post)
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
        } else if (result.passed) {
            passed.push(result);
            stats.passed++;
        } else {
            filtered.push(result);
            stats.filtered++;
        }
    }

    // VRAM management: unload L2 model after ALL posts processed
    await deps.ollama.unloadModel(config.model, { signal: deps.signal });
    deps.auditLogger.log("system", "model_unloaded", config.model, {
        layer: "l2",
        postsProcessed: posts.length,
    });

    // Log L2 completion
    deps.auditLogger.log("system", "l2_process_complete", config.cycleId, {
        total: stats.total,
        passed: stats.passed,
        filtered: stats.filtered,
        failed: stats.failed,
    });

    return { passed, filtered, failed, stats };
}
