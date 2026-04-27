// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 0 — Feedback & RAG Types
 *
 * Types for operator feedback (binary positive/negative),
 * interest profile (centroid-based), and similar post results.
 *
 * NOTE: These are SEPARATE from Shell 3's feedback (approve/reject/rescue).
 * Shell 6 feedback is binary and used for RAG learning.
 *
 * @module types/feedback
 */

/** Operator feedback record (one per post, binary) */
export interface OperatorFeedback {
    id: number;
    post_id: string;
    feedback: 'positive' | 'negative';
    l3_relevance_at_feedback: number | null;
    l2_category_at_feedback: string | null;
    position_in_feed: number | null;
    created_at: string;
}

/** Feedback embedding record for vector search */
export interface FeedbackEmbedding {
    post_id: string;
    feedback: 'positive' | 'negative';
    vector: Float32Array;
    decay_weight: number;
    created_at: string;
}

/** Interest profile (singleton — always id=1) */
export interface InterestProfile {
    id: number;
    version: number;
    positive_centroid: Float32Array | null;
    negative_centroid: Float32Array | null;
    total_positive: number;
    total_negative: number;
    top_topics: string[];
    confidence: number;
    last_updated: string | null;
}

/** Similar post result from vector search */
export interface SimilarPost {
    post_id: string;
    feedback: 'positive' | 'negative';
    similarity: number;
    decay_weight: number;
    final_score: number;
}

/** Operator feedback stats aggregation */
export interface OperatorFeedbackStats {
    total: number;
    positive: number;
    negative: number;
    profile_confidence: number;
    recent_7d: {
        positive: number;
        negative: number;
    };
    feedback_rate: number;
}
