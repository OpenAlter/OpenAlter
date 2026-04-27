// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 2 — Interest Profile Builder
 *
 * Builds an interest profile from operator feedback embeddings.
 * - computeCentroid: weighted average of feedback vectors
 * - buildInterestProfile: centroid computation + topic extraction + confidence
 * - updateDecayWeights: exponential decay with 14-day half-life
 *
 * Confidence follows sigmoid curve: 20 feedbacks → ~0.5, 100 → ~0.9.
 * Minimum threshold: 10 positive + 10 negative before profile is usable.
 *
 * @module rag/interest_profile
 */

import type { DatabaseManager } from "../storage/database.js";
import type { InterestProfile } from "../types/feedback.js";
import { deserializeVector } from "./vector_search.js";

/**
 * Compute weighted centroid of a set of vectors.
 * centroid = Σ(vector_i * weight_i) / Σ(weight_i)
 *
 * Returns null if no vectors provided.
 */
export function computeCentroid(
    vectors: Array<{ vector: Float32Array; weight: number }>,
): Float32Array | null {
    if (vectors.length === 0) return null;

    const dim = vectors[0].vector.length;
    const sum = new Float32Array(dim);
    let totalWeight = 0;

    for (const { vector, weight } of vectors) {
        for (let i = 0; i < dim; i++) {
            sum[i] += vector[i] * weight;
        }
        totalWeight += weight;
    }

    if (totalWeight === 0) return null;

    // Normalize by total weight
    for (let i = 0; i < dim; i++) {
        sum[i] /= totalWeight;
    }

    return sum;
}

/**
 * Compute confidence score using sigmoid curve.
 *
 * sigmoid(x) = 1 / (1 + e^(-k*(x-x0)))
 * - x = total feedbacks
 * - x0 = 20 (midpoint — 20 feedbacks → 0.5 confidence)
 * - k = 0.1 (steepness)
 *
 * Results: 0 → 0.12, 10 → 0.27, 20 → 0.5, 50 → 0.95, 100 → 0.9997
 */
export function computeConfidence(totalFeedbacks: number): number {
    const k = 0.1;
    const x0 = 20;
    return 1 / (1 + Math.exp(-k * (totalFeedbacks - x0)));
}

/**
 * Build an interest profile from all feedback embeddings.
 *
 * 1. Fetch all feedback_embeddings grouped by feedback
 * 2. Compute weighted centroid for positive (with decay)
 * 3. Compute weighted centroid for negative (with decay)
 * 4. Extract top_topics from positive posts (from filter_results L2 category)
 * 5. Compute confidence based on feedback count (sigmoid)
 * 6. UPSERT into interest_profile table
 */
export function buildInterestProfile(db: DatabaseManager): InterestProfile {
    const raw = db.getRawDatabase();

    // Fetch all feedback embeddings
    const rows = raw.prepare(
        'SELECT post_id, feedback, vector, decay_weight FROM feedback_embeddings'
    ).all() as Array<{
        post_id: string;
        feedback: string;
        vector: Buffer;
        decay_weight: number;
    }>;

    const positiveVectors: Array<{ vector: Float32Array; weight: number }> = [];
    const negativeVectors: Array<{ vector: Float32Array; weight: number }> = [];
    const positivePostIds: string[] = [];

    for (const row of rows) {
        const vector = deserializeVector(row.vector);
        const entry = { vector, weight: row.decay_weight };

        if (row.feedback === 'positive') {
            positiveVectors.push(entry);
            positivePostIds.push(row.post_id);
        } else {
            negativeVectors.push(entry);
        }
    }

    // Compute centroids
    const positiveCentroid = computeCentroid(positiveVectors);
    const negativeCentroid = computeCentroid(negativeVectors);

    // Extract top topics from positive posts (L2 categories)
    const topTopics: string[] = [];
    if (positivePostIds.length > 0) {
        const placeholders = positivePostIds.map(() => '?').join(',');
        const topicRows = raw.prepare(
            `SELECT l2_category, COUNT(*) as cnt FROM filter_results 
             WHERE post_id IN (${placeholders}) AND l2_category IS NOT NULL 
             GROUP BY l2_category ORDER BY cnt DESC LIMIT 5`
        ).all(...positivePostIds) as Array<{ l2_category: string; cnt: number }>;
        topTopics.push(...topicRows.map(r => r.l2_category));
    }

    // Compute confidence
    const totalFeedbacks = positiveVectors.length + negativeVectors.length;
    const confidence = computeConfidence(totalFeedbacks);

    // Serialize centroids to BLOBs
    const posCentroidBlob = positiveCentroid
        ? Buffer.from(positiveCentroid.buffer, positiveCentroid.byteOffset, positiveCentroid.byteLength)
        : null;
    const negCentroidBlob = negativeCentroid
        ? Buffer.from(negativeCentroid.buffer, negativeCentroid.byteOffset, negativeCentroid.byteLength)
        : null;

    // UPSERT interest profile
    raw.prepare(`
        INSERT INTO interest_profile (id, version, positive_centroid, negative_centroid, 
            total_positive, total_negative, top_topics, confidence, last_updated)
        VALUES (1, 1, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(id) DO UPDATE SET
            version = version + 1,
            positive_centroid = excluded.positive_centroid,
            negative_centroid = excluded.negative_centroid,
            total_positive = excluded.total_positive,
            total_negative = excluded.total_negative,
            top_topics = excluded.top_topics,
            confidence = excluded.confidence,
            last_updated = excluded.last_updated
    `).run(
        posCentroidBlob,
        negCentroidBlob,
        positiveVectors.length,
        negativeVectors.length,
        JSON.stringify(topTopics),
        confidence,
    );

    return {
        id: 1,
        version: 0, // will be overwritten by DB
        positive_centroid: positiveCentroid,
        negative_centroid: negativeCentroid,
        total_positive: positiveVectors.length,
        total_negative: negativeVectors.length,
        top_topics: topTopics,
        confidence,
        last_updated: null,
    };
}

/**
 * Update decay weights for all feedback embeddings.
 *
 * Exponential decay: decay_weight = 2^(-age_days / 14)
 * Half-life = 14 days.
 *
 * Cleanup: delete entries with decay < 0.05 AND age > 90 days.
 *
 * @returns { updated: number, deleted: number }
 */
export function updateDecayWeights(db: DatabaseManager): { updated: number; deleted: number } {
    const raw = db.getRawDatabase();

    // Update decay weights: 2^(-age_days / 14)
    const updateResult = raw.prepare(`
        UPDATE feedback_embeddings 
        SET decay_weight = POWER(2.0, -(julianday('now') - julianday(created_at)) / 14.0)
    `).run();

    // Delete old entries with very low decay
    const deleteResult = raw.prepare(`
        DELETE FROM feedback_embeddings 
        WHERE decay_weight < 0.05 
        AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')
    `).run();

    return {
        updated: updateResult.changes,
        deleted: deleteResult.changes,
    };
}
