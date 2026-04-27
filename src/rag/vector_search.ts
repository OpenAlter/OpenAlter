// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 2 — Vector Search
 *
 * Pure math functions for cosine similarity and similar post
 * retrieval from feedback_embeddings. No Ollama dependency.
 *
 * findSimilarPosts: fetch top 20 by cosine → re-rank with decay → return top N.
 * Decay is post-processing, not part of cosine computation.
 *
 * @module rag/vector_search
 */

import type { DatabaseManager } from "../storage/database.js";
import type { SimilarPost } from "../types/feedback.js";

/**
 * Compute cosine similarity between two vectors.
 *
 * cos(a,b) = dot(a,b) / (||a|| * ||b||)
 *
 * Edge cases:
 * - Zero vector → returns 0.0 (not NaN)
 * - Different dimensions → throws Error
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
    if (a.length !== b.length) {
        throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
    }

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);

    // Zero vector → return 0 (not NaN)
    if (denominator === 0) return 0;

    return dot / denominator;
}

/**
 * Deserialize a BLOB (Buffer) to Float32Array.
 * Matches the pattern used in DatabaseManager.getRecentEmbeddings().
 */
export function deserializeVector(buffer: Buffer): Float32Array {
    return new Float32Array(
        buffer.buffer,
        buffer.byteOffset,
        buffer.byteLength / Float32Array.BYTES_PER_ELEMENT,
    );
}

/**
 * Find posts similar to a query vector from feedback_embeddings.
 *
 * Algorithm:
 * 1. Fetch ALL feedback_embeddings where decay_weight > 0.1
 * 2. Compute cosine similarity for each against query vector
 * 3. final_score = cosine_sim * decay_weight
 * 4. Sort by final_score DESC
 * 5. Return top N (default 5)
 *
 * SQLite brute-force is OK for PoC: 100K vectors × 384 dim ≈ 20-40ms.
 */
export function findSimilarPosts(
    queryVector: Float32Array,
    db: DatabaseManager,
    limit: number = 5,
): SimilarPost[] {
    const raw = db.getRawDatabase();

    // 1. Fetch all feedback embeddings with meaningful decay
    const rows = raw.prepare(
        'SELECT post_id, feedback, vector, decay_weight FROM feedback_embeddings WHERE decay_weight > 0.1'
    ).all() as Array<{
        post_id: string;
        feedback: string;
        vector: Buffer;
        decay_weight: number;
    }>;

    if (rows.length === 0) return [];

    // 2+3. Compute cosine similarity and final score
    const scored: SimilarPost[] = rows.map(row => {
        const vector = deserializeVector(row.vector);
        const similarity = cosineSimilarity(queryVector, vector);
        const finalScore = similarity * row.decay_weight;

        return {
            post_id: row.post_id,
            feedback: row.feedback as 'positive' | 'negative',
            similarity,
            decay_weight: row.decay_weight,
            final_score: finalScore,
        };
    });

    // 4+5. Sort DESC and return top N
    scored.sort((a, b) => b.final_score - a.final_score);
    return scored.slice(0, limit);
}
