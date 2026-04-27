// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 1 — Cross-Validator
 *
 * Multi-model cross-validation orchestrator. Runs L3 inference with
 * a primary model and an optional validator model, compares results,
 * and produces a unified CrossValidationResult.
 *
 * Key principles:
 * - SI-20: Both models get IDENTICAL context (same sanitized post,
 *   same RAG context, same values fragment, same operator interests).
 *   Only the model name differs in the request.
 * - Sequential-first: Default concurrency=1, models swapped in sequence.
 * - Graceful degradation: Validator failure NEVER blocks pipeline.
 *
 * @module pipeline
 */

import type { OllamaClient, OllamaChatRequest, OllamaChatResponse } from "../llm/ollama_client.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import { validateL3Output } from "../llm/output_validator.js";
import type { L3Output } from "../llm/output_validator.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type {
    CrossValidationConfig,
    CrossValidationResult,
    SingleModelResult,
} from "../types/cross-validation.js";

// ═══════════════════════════════════════════════════════════════
// Helper: Run a single L3 inference and validate output
// ═══════════════════════════════════════════════════════════════

/**
 * Run L3 inference with a specific model and validate the output.
 * Returns a SingleModelResult on success, throws on failure.
 */
async function runL3Inference(
    request: OllamaChatRequest,
    post: NormalizedPost,
    ollama: OllamaClient,
): Promise<{ result: SingleModelResult; raw: L3Output }> {
    const response: OllamaChatResponse = await ollama.chat(request);

    const tokenUsage = {
        prompt: response.prompt_eval_count ?? 0,
        completion: response.eval_count ?? 0,
    };

    // Parse and validate L3 output
    const rawContent = response.message.content;
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawContent);
    } catch {
        throw new Error(`Invalid JSON from model ${request.model}: ${rawContent.slice(0, 200)}`);
    }

    const validation = validateL3Output(rawContent, post);
    if (!validation.valid) {
        throw new Error(`L3 output validation failed for ${request.model}: ${validation.error}`);
    }

    const l3Output = parsed as L3Output;

    return {
        result: {
            model: request.model,
            relevance: l3Output.relevance,
            summary: l3Output.summary,
            reason: l3Output.reason,
            tokenUsage,
        },
        raw: l3Output,
    };
}

// ═══════════════════════════════════════════════════════════════
// Helper: Build single-model (skip) result
// ═══════════════════════════════════════════════════════════════

function buildSkipResult(
    primaryResult: SingleModelResult,
    skipReason: string,
): CrossValidationResult {
    return {
        performed: false,
        skipReason,
        primaryResult,
        validatorResult: null,
        agreement: null,
        delta: null,
        finalRelevance: primaryResult.relevance,
        finalSummary: primaryResult.summary,
        finalReason: primaryResult.reason,
        disagreementFlag: false,
    };
}

// ═══════════════════════════════════════════════════════════════
// Main: crossValidate()
// ═══════════════════════════════════════════════════════════════

/**
 * Cross-validate a post using primary and validator models.
 *
 * @param post - The post being scored (used only for output validation context)
 * @param l3Request - Pre-built L3 request (SI-20: contains identical context for both models).
 *                    The model field in this request is the PRIMARY model.
 * @param config - Cross-validation configuration
 * @param ollama - OllamaClient instance
 * @param auditLogger - Audit logger for disagreement/error logging
 * @returns CrossValidationResult with final scores and comparison data
 */
export async function crossValidate(
    post: NormalizedPost,
    l3Request: OllamaChatRequest,
    config: CrossValidationConfig,
    ollama: OllamaClient,
    auditLogger: AuditLogger,
): Promise<CrossValidationResult> {

    // ── Step 1: Check activation conditions ──────────────────
    // All 4 must be true for cross-validation to proceed

    if (!config.enabled) {
        // Run primary only — master switch off
        const { result: primaryResult } = await runL3Inference(l3Request, post, ollama);
        return buildSkipResult(primaryResult, "cross_validation_disabled");
    }

    if (!config.validatorModel) {
        const { result: primaryResult } = await runL3Inference(l3Request, post, ollama);
        return buildSkipResult(primaryResult, "no_validator_model");
    }

    if (config.validatorModel === config.primaryModel) {
        const { result: primaryResult } = await runL3Inference(l3Request, post, ollama);
        return buildSkipResult(primaryResult, "validator_same_as_primary");
    }

    // ── Step 2: Build validator request (SI-20 enforcement) ──
    // Clone the request and ONLY swap the model name.
    // Everything else (system prompt, user message, format, options) stays IDENTICAL.
    const validatorRequest: OllamaChatRequest = {
        ...l3Request,
        model: config.validatorModel,
    };

    // ── Step 3: Run inference (sequential or parallel) ───────
    let primaryResult: SingleModelResult;
    let validatorResult: SingleModelResult;

    if (config.concurrency >= 2) {
        // ── Parallel mode ──
        const [primaryOutcome, validatorOutcome] = await Promise.all([
            runL3Inference(l3Request, post, ollama).catch((err: Error) => ({ error: err })),
            runL3Inference(validatorRequest, post, ollama).catch((err: Error) => ({ error: err })),
        ]);

        // Primary failure is fatal — we need at least the primary result
        if ("error" in primaryOutcome) {
            throw primaryOutcome.error;
        }
        primaryResult = primaryOutcome.result;

        // Validator failure → graceful degradation
        if ("error" in validatorOutcome) {
            auditLogger.log("system", "cross_validation_validator_error", post.id, {
                error: validatorOutcome.error.message,
                mode: "parallel",
            });
            return buildSkipResult(primaryResult, `validator_error: ${validatorOutcome.error.message}`);
        }
        validatorResult = validatorOutcome.result;

    } else {
        // ── Sequential mode (default) ──
        // Run primary first
        const primaryOutcome = await runL3Inference(l3Request, post, ollama);
        primaryResult = primaryOutcome.result;

        // Unload primary model to free VRAM before loading validator
        await ollama.unloadModel(config.primaryModel);

        // Run validator
        try {
            const validatorOutcome = await runL3Inference(validatorRequest, post, ollama);
            validatorResult = validatorOutcome.result;
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            auditLogger.log("system", "cross_validation_validator_error", post.id, {
                error: errorMessage,
                mode: "sequential",
            });
            return buildSkipResult(primaryResult, `validator_error: ${errorMessage}`);
        }

        // Unload validator model
        await ollama.unloadModel(config.validatorModel);
    }

    // ── Step 4: Compare results ─────────────────────────────
    const delta = Math.abs(primaryResult.relevance - validatorResult.relevance);
    const agreement = delta <= config.disagreementThreshold;

    let finalRelevance: number;
    if (agreement) {
        // Agreement → averaged score
        finalRelevance = (primaryResult.relevance + validatorResult.relevance) / 2;
    } else {
        // Disagreement → primary score (primary has authority)
        finalRelevance = primaryResult.relevance;

        // Log disagreement to audit
        auditLogger.log("system", "cross_validation_disagreement", post.id, {
            primaryModel: primaryResult.model,
            primaryScore: primaryResult.relevance,
            validatorModel: validatorResult.model,
            validatorScore: validatorResult.relevance,
            delta,
            threshold: config.disagreementThreshold,
        });
    }

    return {
        performed: true,
        skipReason: null,
        primaryResult,
        validatorResult,
        agreement,
        delta,
        finalRelevance,
        finalSummary: primaryResult.summary,
        finalReason: primaryResult.reason,
        disagreementFlag: !agreement,
    };
}
