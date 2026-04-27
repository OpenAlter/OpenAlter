// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 2+3 — RAG Barrel Export
 * @module rag
 */

export { cosineSimilarity, findSimilarPosts, deserializeVector } from './vector_search.js';
export { buildInterestProfile, computeCentroid, computeConfidence, updateDecayWeights } from './interest_profile.js';
export { buildRAGContext, estimateTokens, truncateToTokens, RAG_TOKEN_BUDGET, RAG_CONFIDENCE_THRESHOLD } from './context_builder.js';
export { actionToRagLabel, recordOperatorFeedback } from './feedback_sink.js';
export type { RagLabel } from './feedback_sink.js';
