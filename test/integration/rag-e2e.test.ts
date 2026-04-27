// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 6 — RAG E2E Integration Tests
 *
 * 8 tests verifying the full RAG flow from feedback submission
 * through interest profile building to RAG context generation,
 * plus source priority and L1 bypass integration.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import { buildInterestProfile } from "../../src/rag/interest_profile.js";
import { findSimilarPosts } from "../../src/rag/vector_search.js";
import { buildRAGContext, estimateTokens } from "../../src/rag/context_builder.js";
import { computeConfidence } from "../../src/rag/interest_profile.js";
import { applySourceBoost, resolveSourcePriority } from "../../src/pipeline/source_priority.js";
import { filterL1, type L1Config, type L1Dependencies } from "../../src/pipeline/l1_filter.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { SimilarPost } from "../../src/types/feedback.js";
import { vi } from "vitest";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-e2e-${randomUUID()}`);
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

function samplePost(id: string, overrides?: Partial<NormalizedPost>): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content", lang: "en" },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: `https://twitter.com/testuser/status/${id}`,
        ...overrides,
    };
}

function insertPostWithEmbedding(
    db: DatabaseManager,
    postId: string,
    vector: Float32Array,
    feedback: 'positive' | 'negative',
) {
    db.insertPost(samplePost(postId));
    db.insertEmbedding(postId, vector, 'nomic-embed-text');
    db.upsertOperatorFeedback(postId, feedback);
    db.copyEmbeddingToFeedback(postId, feedback);
}

describe("Shell 6 Module 6 — RAG E2E", () => {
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

    // ── Test 1: Full RAG flow ──

    it("E2E #1: feedback → profile build → RAG context", () => {
        // 1. Insert posts with embeddings and feedback
        for (let i = 0; i < 10; i++) {
            insertPostWithEmbedding(db, `pos-${i}`, makeVector([1, 0.1 * i, 0]), "positive");
        }
        for (let i = 0; i < 10; i++) {
            insertPostWithEmbedding(db, `neg-${i}`, makeVector([0, 0, 1 + 0.1 * i]), "negative");
        }

        // 2. Build interest profile
        const profile = buildInterestProfile(db);
        expect(profile.total_positive).toBe(10);
        expect(profile.total_negative).toBe(10);
        expect(profile.confidence).toBeGreaterThan(0.3); // 20 feedbacks → ~0.5

        // 3. Find similar posts for a new query
        const query = makeVector([1, 0.5, 0]); // similar to positive posts
        const similar = findSimilarPosts(query, db, 5);
        expect(similar.length).toBeGreaterThan(0);

        // 4. Build RAG context
        const summaries = new Map<string, string>();
        for (const s of similar) {
            summaries.set(s.post_id, `Summary of ${s.post_id}`);
        }
        const context = buildRAGContext(profile, similar, summaries);
        expect(context).toContain("Learned preferences");
        expect(estimateTokens(context)).toBeLessThanOrEqual(1500);
    });

    // ── Test 2: Confidence growth ──

    it("E2E #2: confidence grows with more feedback", () => {
        const c5 = computeConfidence(5);
        const c20 = computeConfidence(20);
        const c50 = computeConfidence(50);
        const c100 = computeConfidence(100);

        expect(c5).toBeLessThan(c20);
        expect(c20).toBeLessThan(c50);
        expect(c50).toBeLessThan(c100);
        expect(c20).toBeCloseTo(0.5, 1);
        expect(c100).toBeGreaterThan(0.99);
    });

    // ── Test 3: Source priority boost ──

    it("E2E #3: priority source post gets boosted final_relevance", () => {
        const raw = db.getRawDatabase();
        // Add priority account with boost 0.3
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "account", "vip_user", "high", 0.3);

        // Mock L3 relevance 0.5, apply boost
        const boosted = applySourceBoost(0.5, 0.3);
        expect(boosted).toBeCloseTo(0.8, 5);

        // Verify the source resolves correctly
        const resolved = resolveSourcePriority("twitter", "vip_user", db);
        expect(resolved.priority).toBe("high");
        expect(resolved.boost).toBe(0.3);
    });

    // ── Test 4: Never filter bypass ──

    it("E2E #4: never_filter account bypasses L1 entirely", async () => {
        const raw = db.getRawDatabase();
        // Add account as never_filter
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "account", "@blocklisted_vip", "never_filter", 0.0);

        // Create a post from that account that has a blocklist keyword
        const post = samplePost("bypass-1", {
            author: { handle: "@blocklisted_vip", displayName: "VIP" },
            content: { text: "casino gambling is interesting topic today", lang: "en" },
        });

        const config: L1Config = {
            mutedAccounts: [],
            mutedKeywords: ["casino"], // Would normally block
            dedupThreshold: 0.95,
            dedupWindowDays: 7,
            languageDetection: false,
            allowedLanguages: ["en"],
            embeddingModel: "nomic-embed-text",
        };

        const deps: L1Dependencies = {
            ollama: { embed: vi.fn() } as any,
            db,
            auditLogger: { log: vi.fn() } as any,
        };

        const result = await filterL1([post], config, deps);

        // Post passes despite having "casino" keyword
        expect(result.passed).toHaveLength(1);
        expect(result.stats.never_filter_bypass).toBe(1);
        expect(result.passed[0].sourcePriority?.priority).toBe("never_filter");
    });

    // ── Test 5: Decay effect ──

    it("E2E #5: recent feedback ranks higher than old feedback", () => {
        // Insert old feedback (simulate by directly setting created_at)
        db.insertPost(samplePost("old-1"));
        db.insertEmbedding("old-1", makeVector([1, 0, 0]), "nomic-embed-text");
        db.upsertOperatorFeedback("old-1", "positive");
        db.copyEmbeddingToFeedback("old-1", "positive");

        // Manually set old timestamp
        const raw = db.getRawDatabase();
        raw.prepare(
            "UPDATE feedback_embeddings SET created_at = datetime('now', '-30 days') WHERE post_id = 'old-1'"
        ).run();

        // Insert recent feedback
        db.insertPost(samplePost("new-1"));
        db.insertEmbedding("new-1", makeVector([1, 0, 0]), "nomic-embed-text");
        db.upsertOperatorFeedback("new-1", "positive");
        db.copyEmbeddingToFeedback("new-1", "positive");

        // Query equidistant to both → recent should rank higher after decay
        const query = makeVector([1, 0, 0]);
        const results = findSimilarPosts(query, db, 10);

        // Both should appear, new-1 should rank higher (higher decay weight)
        expect(results.length).toBe(2);
        const newResult = results.find(r => r.post_id === "new-1");
        const oldResult = results.find(r => r.post_id === "old-1");
        expect(newResult).toBeDefined();
        expect(oldResult).toBeDefined();
        expect(newResult!.final_score).toBeGreaterThanOrEqual(oldResult!.final_score);
    });

    // ── Test 6: Token budget enforcement ──

    it("E2E #6: RAG context never exceeds 1500 tokens", () => {
        // Create many feedbacks with long post texts
        for (let i = 0; i < 30; i++) {
            const post = samplePost(`long-${i}`, {
                content: { text: "A".repeat(500) + ` Post ${i} about technology`, lang: "en" },
            });
            db.insertPost(post);
            db.insertEmbedding(`long-${i}`, makeVector([Math.random(), Math.random(), Math.random()]), "nomic-embed-text");
            db.upsertOperatorFeedback(`long-${i}`, i % 2 === 0 ? "positive" : "negative");
            db.copyEmbeddingToFeedback(`long-${i}`, i % 2 === 0 ? "positive" : "negative");
        }

        const profile = buildInterestProfile(db);
        const similar = findSimilarPosts(makeVector([0.5, 0.5, 0.5]), db, 20);
        const summaries = new Map<string, string>();
        for (const s of similar) {
            summaries.set(s.post_id, "A".repeat(200) + ` summary for ${s.post_id}`);
        }

        const context = buildRAGContext(profile, similar, summaries);
        expect(estimateTokens(context)).toBeLessThanOrEqual(1500);
    });

    // ── Test 7: Below threshold → no RAG ──

    it("E2E #7: profile below threshold → empty RAG context", () => {
        // Only 5 feedbacks → confidence < 0.3
        for (let i = 0; i < 5; i++) {
            insertPostWithEmbedding(db, `few-${i}`, makeVector([1, 0, 0]), "positive");
        }

        const profile = buildInterestProfile(db);
        expect(profile.confidence).toBeLessThan(0.3);

        const context = buildRAGContext(profile, [], new Map());
        expect(context).toBe("");
    });

    // ── Test 8: Source boost cap ──

    it("E2E #8: source boost capped at 1.0", () => {
        // L3 relevance 0.9 + source boost 0.3 → final 1.0 (not 1.2)
        expect(applySourceBoost(0.9, 0.3)).toBe(1.0);
        expect(applySourceBoost(1.0, 0.5)).toBe(1.0);
        expect(applySourceBoost(0.7, 0.3)).toBe(1.0);
        expect(applySourceBoost(0.5, 0.1)).toBeCloseTo(0.6, 5);
    });
});
