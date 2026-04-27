// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 — Feedback sink helper
 *
 * Shared write path for RAG learning: maps Shell 3 action to a label and
 * records into operator_feedback + feedback_embeddings.
 *
 * @module rag/feedback_sink
 */

import type { DatabaseManager } from "../storage/database.js";

export type RagLabel = "positive" | "negative";

/**
 * Map Shell 3 feedback action to RAG learning label.
 * Returns null for actions that should not contribute to the preference profile.
 */
export function actionToRagLabel(action: string): RagLabel | null {
    if (action === "approve") return "positive";
    if (action === "reject") return "negative";
    return null;
}

/**
 * Record operator feedback into the RAG learning tables.
 * Writes to operator_feedback (auto-enriched with L3 relevance + L2 category)
 * and attempts to mirror the post's embedding into feedback_embeddings.
 * Embedding miss is non-fatal — returned as embedding_copied=false.
 */
export function recordOperatorFeedback(
    db: DatabaseManager,
    postId: string,
    label: RagLabel,
): {
    enriched: { l3_relevance: number | null; l2_category: string | null };
    embedding_copied: boolean;
} {
    const { enriched } = db.upsertOperatorFeedback(postId, label);
    const embedding_copied = db.copyEmbeddingToFeedback(postId, label);
    return { enriched, embedding_copied };
}
