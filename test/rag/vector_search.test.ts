// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 2+3 — Vector Search + Context Builder Tests
 *
 * Tests for cosineSimilarity, findSimilarPosts, interest profile,
 * decay weights, RAG context builder, and token estimation.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import { cosineSimilarity, findSimilarPosts, deserializeVector } from "../../src/rag/vector_search.js";
import { computeCentroid, computeConfidence, buildInterestProfile, updateDecayWeights } from "../../src/rag/interest_profile.js";
import { buildRAGContext, estimateTokens, truncateToTokens, RAG_CONFIDENCE_THRESHOLD } from "../../src/rag/context_builder.js";
import type { InterestProfile, SimilarPost } from "../../src/types/feedback.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-rag-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDb(): { db: DatabaseManager; dir: string } {
    const dir = makeTmpDir();
    const db = new DatabaseManager(join(dir, "test.db"));
    db.initialize();
    return { db, dir };
}

function makeVector(values: number[]): Float32Array {
    return new Float32Array(values);
}

function serializeVector(v: Float32Array): Buffer {
    return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

function samplePost(id: string): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content", lang: "en" },
        media: undefined,
        metrics: { likes: 10, reposts: 2, replies: 1 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
    };
}

function insertPostWithEmbedding(db: DatabaseManager, postId: string, vector: Float32Array, feedback?: 'positive' | 'negative') {
    db.insertPost(samplePost(postId));
    db.insertEmbedding(postId, vector, 'nomic-embed-text');
    if (feedback) {
        db.upsertOperatorFeedback(postId, feedback);
        db.copyEmbeddingToFeedback(postId, feedback);
    }
}

describe("Module 2 — Vector Search", () => {
    // ── cosineSimilarity tests ──

    it("#1: cosineSimilarity of identical vectors = 1.0", () => {
        const v = makeVector([1, 2, 3, 4, 5]);
        expect(cosineSimilarity(v, v)).toBeCloseTo(1.0, 5);
    });

    it("#2: cosineSimilarity of orthogonal vectors = 0.0", () => {
        const a = makeVector([1, 0, 0]);
        const b = makeVector([0, 1, 0]);
        expect(cosineSimilarity(a, b)).toBeCloseTo(0.0, 5);
    });

    it("#3: cosineSimilarity of opposite vectors = -1.0", () => {
        const a = makeVector([1, 2, 3]);
        const b = makeVector([-1, -2, -3]);
        expect(cosineSimilarity(a, b)).toBeCloseTo(-1.0, 5);
    });

    it("#4: cosineSimilarity of zero vector = 0.0", () => {
        const a = makeVector([0, 0, 0]);
        const b = makeVector([1, 2, 3]);
        expect(cosineSimilarity(a, b)).toBeCloseTo(0.0, 5);
    });

    it("#5: cosineSimilarity throws on dimension mismatch", () => {
        const a = makeVector([1, 2, 3]);
        const b = makeVector([1, 2]);
        expect(() => cosineSimilarity(a, b)).toThrow("Vector dimension mismatch");
    });

    // ── deserializeVector ──

    it("#6: deserializeVector round-trips Float32Array", () => {
        const original = makeVector([0.1, 0.5, -0.3, 0.9]);
        const buffer = serializeVector(original);
        const restored = deserializeVector(buffer);
        expect(restored.length).toBe(4);
        for (let i = 0; i < 4; i++) {
            expect(restored[i]).toBeCloseTo(original[i], 5);
        }
    });

    // ── findSimilarPosts ──

    describe("findSimilarPosts", () => {
        let db: DatabaseManager;
        let testDir: string;

        beforeEach(() => {
            const result = makeDb();
            db = result.db;
            testDir = result.dir;
        });

        afterEach(() => {
            try { db.close(); } catch { /* already closed */ }
            rmSync(testDir, { recursive: true, force: true });
        });

        it("#7: returns empty array when no feedback embeddings exist", () => {
            const query = makeVector([1, 0, 0]);
            const results = findSimilarPosts(query, db, 5);
            expect(results).toEqual([]);
        });

        it("#8: returns top N posts sorted by final_score DESC", () => {
            // Insert 3 posts with different similarity to query [1, 0, 0]
            insertPostWithEmbedding(db, "post-1", makeVector([1, 0, 0]), "positive");   // exact match
            insertPostWithEmbedding(db, "post-2", makeVector([0.7, 0.7, 0]), "negative"); // partial match
            insertPostWithEmbedding(db, "post-3", makeVector([0, 1, 0]), "positive");   // orthogonal

            const query = makeVector([1, 0, 0]);
            const results = findSimilarPosts(query, db, 2);

            expect(results.length).toBe(2);
            expect(results[0].post_id).toBe("post-1"); // highest similarity
            expect(results[0].final_score).toBeGreaterThan(results[1].final_score);
        });
    });
});

describe("Module 2 — Interest Profile", () => {
    // ── computeCentroid ──

    it("#9: computeCentroid of single vector = itself", () => {
        const v = makeVector([1, 2, 3]);
        const centroid = computeCentroid([{ vector: v, weight: 1.0 }]);
        expect(centroid).not.toBeNull();
        for (let i = 0; i < 3; i++) {
            expect(centroid![i]).toBeCloseTo(v[i], 5);
        }
    });

    it("#10: computeCentroid of empty array = null", () => {
        expect(computeCentroid([])).toBeNull();
    });

    it("#11: computeCentroid with weights computes weighted average", () => {
        const v1 = makeVector([1, 0]);
        const v2 = makeVector([0, 1]);
        const centroid = computeCentroid([
            { vector: v1, weight: 3 },
            { vector: v2, weight: 1 },
        ]);
        expect(centroid).not.toBeNull();
        expect(centroid![0]).toBeCloseTo(0.75, 5); // 3/4
        expect(centroid![1]).toBeCloseTo(0.25, 5); // 1/4
    });

    // ── computeConfidence ──

    it("#12: computeConfidence sigmoid: 0 feedbacks ≈ 0.12, 20 = 0.5, 100 ≈ 1.0", () => {
        const c0 = computeConfidence(0);
        const c20 = computeConfidence(20);
        const c100 = computeConfidence(100);

        expect(c0).toBeGreaterThan(0);
        expect(c0).toBeLessThan(0.2);
        expect(c20).toBeCloseTo(0.5, 2);
        expect(c100).toBeGreaterThan(0.99);
    });

    // ── buildInterestProfile with DB ──

    describe("buildInterestProfile", () => {
        let db: DatabaseManager;
        let testDir: string;

        beforeEach(() => {
            const result = makeDb();
            db = result.db;
            testDir = result.dir;
        });

        afterEach(() => {
            try { db.close(); } catch { /* already closed */ }
            rmSync(testDir, { recursive: true, force: true });
        });

        it("#13: buildInterestProfile creates profile from feedback embeddings", () => {
            insertPostWithEmbedding(db, "pos-1", makeVector([1, 0, 0]), "positive");
            insertPostWithEmbedding(db, "pos-2", makeVector([0.9, 0.1, 0]), "positive");
            insertPostWithEmbedding(db, "neg-1", makeVector([0, 0, 1]), "negative");

            const profile = buildInterestProfile(db);
            expect(profile.total_positive).toBe(2);
            expect(profile.total_negative).toBe(1);
            expect(profile.positive_centroid).not.toBeNull();
            expect(profile.negative_centroid).not.toBeNull();
            expect(profile.confidence).toBeGreaterThan(0);
        });

        it("#14: updateDecayWeights adjusts weights", () => {
            insertPostWithEmbedding(db, "decay-1", makeVector([1, 0, 0]), "positive");

            const result = updateDecayWeights(db);
            // Recently created → decay should be very close to 1.0
            expect(result.updated).toBe(1);
            expect(result.deleted).toBe(0);

            const raw = db.getRawDatabase();
            const row = raw.prepare(
                'SELECT decay_weight FROM feedback_embeddings WHERE post_id = ?'
            ).get("decay-1") as { decay_weight: number };
            expect(row.decay_weight).toBeGreaterThan(0.9);
        });
    });
});

describe("Module 3 — RAG Context Builder", () => {
    // ── estimateTokens ──

    it("#15: estimateTokens: 1 token ≈ 4 chars", () => {
        expect(estimateTokens("1234")).toBe(1);
        expect(estimateTokens("12345")).toBe(2);
        expect(estimateTokens("")).toBe(0);
    });

    it("#16: truncateToTokens respects budget", () => {
        const text = "A".repeat(100); // 25 tokens
        const truncated = truncateToTokens(text, 10); // 40 chars
        expect(truncated.length).toBeLessThanOrEqual(40);
    });

    // ── buildRAGContext ──

    function makeProfile(overrides?: Partial<InterestProfile>): InterestProfile {
        return {
            id: 1,
            version: 1,
            positive_centroid: makeVector([1, 0, 0]),
            negative_centroid: makeVector([0, 0, 1]),
            total_positive: 30,
            total_negative: 10,
            top_topics: ["zprava", "analyza"],
            confidence: 0.7,
            last_updated: "2026-01-15T10:00:00.000Z",
            ...overrides,
        };
    }

    function makeSimilarPosts(count: number): SimilarPost[] {
        return Array.from({ length: count }, (_, i) => ({
            post_id: `sp-${i}`,
            feedback: (i % 2 === 0 ? 'positive' : 'negative') as 'positive' | 'negative',
            similarity: 0.9 - i * 0.1,
            decay_weight: 1.0,
            final_score: 0.9 - i * 0.1,
        }));
    }

    function makeSummaries(posts: SimilarPost[]): Map<string, string> {
        const map = new Map<string, string>();
        for (const p of posts) {
            map.set(p.post_id, `Summary of post ${p.post_id}`);
        }
        return map;
    }

    it("#17: buildRAGContext returns empty when confidence ≤ threshold", () => {
        const profile = makeProfile({ confidence: 0.2 });
        const result = buildRAGContext(profile, [], new Map());
        expect(result).toBe("");
    });

    it("#18: buildRAGContext includes preference summary", () => {
        const profile = makeProfile();
        const result = buildRAGContext(profile, [], new Map());
        expect(result).toContain("Learned preferences");
        expect(result).toContain("zprava");
        expect(result).toContain("30 positive");
    });

    it("#19: buildRAGContext includes similar posts when ≥ 3", () => {
        const profile = makeProfile();
        const posts = makeSimilarPosts(5);
        const sums = makeSummaries(posts);
        const result = buildRAGContext(profile, posts, sums);
        expect(result).toContain("Similar past posts");
        expect(result).toContain("sp-0");
    });

    it("#20: buildRAGContext omits similar posts when < 3", () => {
        const profile = makeProfile();
        const posts = makeSimilarPosts(2);
        const sums = makeSummaries(posts);
        const result = buildRAGContext(profile, posts, sums);
        expect(result).not.toContain("Similar past posts");
    });

    it("#21: buildRAGContext includes preference signal at end", () => {
        const profile = makeProfile();
        const result = buildRAGContext(profile, [], new Map());
        expect(result).toContain("Preference signal");
        expect(result).toContain("Boost posts similar to positively rated");
    });

    it("#22: buildRAGContext stays within token budget", () => {
        const profile = makeProfile();
        const posts = makeSimilarPosts(20);
        const sums = makeSummaries(posts);
        const result = buildRAGContext(profile, posts, sums);
        expect(estimateTokens(result)).toBeLessThanOrEqual(1500);
    });

    it("#23: RAG_CONFIDENCE_THRESHOLD is 0.3", () => {
        expect(RAG_CONFIDENCE_THRESHOLD).toBe(0.3);
    });

    it("#24: buildRAGContext with confidence exactly 0.3 returns empty", () => {
        const profile = makeProfile({ confidence: 0.3 });
        const result = buildRAGContext(profile, [], new Map());
        expect(result).toBe("");
    });
});
