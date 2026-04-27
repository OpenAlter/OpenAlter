// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 3 — RAG Context Builder
 *
 * Builds RAG context string for L3 prompt augmentation.
 * Token budget: 1500 total split across 3 sections:
 * - Preference summary (≤300 tokens, always included)
 * - Similar posts (≤1000 tokens, skip if < 3 fit)
 * - Preference signal (≤200 tokens, always at end — model recency bias)
 *
 * Conditional: only included when InterestProfile.confidence > 0.3
 *
 * @module rag/context_builder
 */

import type { InterestProfile, SimilarPost } from "../types/feedback.js";

/** Total RAG token budget (out of ~8192 context window) */
export const RAG_TOKEN_BUDGET = 1500;

/** Per-section budgets */
const PREFERENCE_SUMMARY_BUDGET = 300;
const SIMILAR_POSTS_BUDGET = 1000;
const PREFERENCE_SIGNAL_BUDGET = 200;
const PER_POST_BUDGET = 200;

/** Minimum confidence for RAG inclusion */
export const RAG_CONFIDENCE_THRESHOLD = 0.3;

/**
 * Estimate token count from text.
 * Heuristic: 1 token ≈ 4 characters (for English/Czech mix).
 * Good enough for budgeting — exact tokenization requires model-specific tokenizer.
 */
export function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}

/**
 * Truncate text to fit within a token budget.
 */
export function truncateToTokens(text: string, maxTokens: number): string {
    const maxChars = maxTokens * 4;
    if (text.length <= maxChars) return text;
    return text.slice(0, maxChars - 3) + "...";
}

/**
 * Build RAG context string for L3 prompt augmentation.
 *
 * Returns empty string if:
 * - profile.confidence <= 0.3 (insufficient data)
 * - no profile data available
 *
 * Structure:
 * 1. Preference summary (always include, ≤300 tokens)
 * 2. Similar posts (add while budget allows, ≤200 tokens each, skip if < 3 fit)
 * 3. Preference signal (always at end, ≤200 tokens — model gives more weight to end)
 */
export function buildRAGContext(
    profile: InterestProfile,
    similarPosts: SimilarPost[],
    postSummaries: Map<string, string>,  // post_id → truncated text
): string {
    // Guard: insufficient confidence
    if (profile.confidence <= RAG_CONFIDENCE_THRESHOLD) {
        return "";
    }

    const sections: string[] = [];

    // ── Section 1: Preference summary (≤300 tokens) ──
    const prefSummaryLines: string[] = [];

    if (profile.top_topics.length > 0) {
        prefSummaryLines.push(`Operator consistently rates positively topics: ${profile.top_topics.join(", ")}`);
    }

    prefSummaryLines.push(`Feedback data: ${profile.total_positive} positive, ${profile.total_negative} negative ratings`);
    prefSummaryLines.push(`Learning confidence: ${(profile.confidence * 100).toFixed(0)}%`);

    const prefSummary = prefSummaryLines.join("\n");
    const truncatedPrefSummary = truncateToTokens(prefSummary, PREFERENCE_SUMMARY_BUDGET);

    sections.push("## Learned preferences (from operator feedback)\n");
    sections.push(truncatedPrefSummary);

    // ── Section 2: Similar posts (≤1000 tokens total, ≤200 each) ──
    if (similarPosts.length > 0) {
        const postLines: string[] = [];
        let usedTokens = 0;
        let fittingPosts = 0;

        for (const sp of similarPosts) {
            const summary = postSummaries.get(sp.post_id);
            if (!summary) continue;

            const emoji = sp.feedback === 'positive' ? '👍' : '👎';
            const line = `Post (${emoji}, score ${sp.final_score.toFixed(2)}): "${truncateToTokens(summary, PER_POST_BUDGET - 20)}"`;
            const lineTokens = estimateTokens(line);

            if (usedTokens + lineTokens > SIMILAR_POSTS_BUDGET) break;

            postLines.push(line);
            usedTokens += lineTokens;
            fittingPosts++;
        }

        // Only include if >= 3 posts fit (bad examples worse than none)
        if (fittingPosts >= 3) {
            sections.push("\n\n## Similar past posts\n");
            sections.push(postLines.join("\n"));
        }
    }

    // ── Section 3: Preference signal (always at end, ≤200 tokens) ──
    const signalLines: string[] = [
        "\n\n## Preference signal",
        "Use the above learned preferences and similar post ratings to refine relevance scoring.",
        "Boost posts similar to positively rated content. Reduce posts similar to negatively rated content.",
    ];
    const signal = truncateToTokens(signalLines.join("\n"), PREFERENCE_SIGNAL_BUDGET);
    sections.push(signal);

    // Final budget check
    const fullContext = sections.join("");
    if (estimateTokens(fullContext) > RAG_TOKEN_BUDGET) {
        return truncateToTokens(fullContext, RAG_TOKEN_BUDGET);
    }

    return fullContext;
}
