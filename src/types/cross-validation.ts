// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 0 — Cross-Validation Types
 *
 * Types for multi-model cross-validation pipeline.
 * Used by cross_validator.ts and dissenting_view.ts.
 *
 * @module types
 */

// ═══════════════════════════════════════════════════════════════
// Config
// ═══════════════════════════════════════════════════════════════

/** Aggregated cross-validation config (assembled from operator + filters config) */
export interface CrossValidationConfig {
    /** Master switch — cross-validation enabled */
    enabled: boolean;
    /** Primary model name (from operator.models.l3) */
    primaryModel: string;
    /** Validator model name (null = disabled) */
    validatorModel: string | null;
    /** Delta threshold for agreement/disagreement (default 0.3) */
    disagreementThreshold: number;
    /** LLM concurrency: 1 = sequential (default), 2+ = parallel */
    concurrency: number;
    /** Max output tokens for L3 inference */
    maxOutputTokens: number;
    /** Truncate limit for L3 request */
    truncateLimit: number;
    /** Whether Ollama supports Structured Outputs */
    useStructuredOutputs: boolean;
}

// ═══════════════════════════════════════════════════════════════
// Results
// ═══════════════════════════════════════════════════════════════

/** Result from a single model's L3 inference */
export interface SingleModelResult {
    /** Model name used */
    model: string;
    /** Relevance score 0.0–1.0 */
    relevance: number;
    /** Post summary */
    summary: string;
    /** Relevance reason */
    reason: string;
    /** Token usage */
    tokenUsage: { prompt: number; completion: number } | null;
}

/** Full cross-validation result */
export interface CrossValidationResult {
    /** Whether cross-validation was actually performed */
    performed: boolean;
    /** Why cross-validation was skipped (null if performed) */
    skipReason: string | null;
    /** Primary model result (always present) */
    primaryResult: SingleModelResult;
    /** Validator model result (null if not performed) */
    validatorResult: SingleModelResult | null;
    /** Whether models agree (null if not performed) */
    agreement: boolean | null;
    /** Absolute delta between scores (null if not performed) */
    delta: number | null;
    /** Final relevance score (averaged if agreement, primary if disagreement) */
    finalRelevance: number;
    /** Final summary (from primary model) */
    finalSummary: string;
    /** Final reason (from primary model) */
    finalReason: string;
    /** Whether disagreement flag should be set */
    disagreementFlag: boolean;
}

// ═══════════════════════════════════════════════════════════════
// Database row types (for INSERT into cross_validation_results)
// ═══════════════════════════════════════════════════════════════

/** Row for cross_validation_results table */
export interface CrossValidationRow {
    post_id: string;
    primary_model: string;
    primary_score: number;
    validator_model: string;
    validator_score: number;
    agreement: number; // 0 | 1 (SQLite boolean)
    disagreement_delta: number | null;
}

/** Row for dissenting_views table (M2 — placeholder type) */
export interface DissentingViewRow {
    post_id: string;
    has_alternative: number; // 0 | 1
    checks: string; // JSON array
    applicable_count: number;
    alternative_interpretation: string | null;
    confidence: number | null;
    generated_by_model: string;
    trigger_reason: string;
}
