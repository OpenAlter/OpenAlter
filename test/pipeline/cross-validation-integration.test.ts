// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 3 — Cross-Validation Integration Tests (10 tests)
 *
 * Tests covering: DB storage, filter_results columns, feed API extension,
 * full flow, backward compatibility, FK constraints, JSON validity.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell9-int-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDb(dir?: string): { db: DatabaseManager; dir: string } {
    const d = dir ?? makeTmpDir();
    const dbPath = join(d, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return { db, dir: d };
}

function samplePost(id = `post-${randomUUID()}`): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post for integration testing." },
        media: undefined,
        metrics: { likes: 5, reposts: 1, replies: 0 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/789",
    };
}

function sampleChecksJson(): string {
    return JSON.stringify([
        { id: "CAUSALITY", name: "Causality", applicable: true, finding: "Conflates correlation" },
        { id: "SOURCES", name: "Sources", applicable: false, finding: null },
        { id: "SAMPLE_SIZE", name: "Sample Size", applicable: false, finding: null },
        { id: "COUNTEREXAMPLE", name: "Counterexample", applicable: false, finding: null },
        { id: "MISSING_CONTEXT", name: "Missing Context", applicable: true, finding: "Omits context" },
        { id: "CHERRY_PICKING", name: "Cherry Picking", applicable: false, finding: null },
        { id: "TEMPORAL_RELEVANCE", name: "Temporal Relevance", applicable: false, finding: null },
    ]);
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 9 Module 3 — Cross-Validation Integration", () => {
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

    // ── Test 1: CV result stored and retrieved ──

    it("#1: insertCrossValidationResult stores data correctly", () => {
        const post = samplePost("cv-post-1");
        db.insertPost(post);
        db.insertFilterResult({
            post_id: "cv-post-1", cycle_id: "cycle-1",
            l1_passed: 1, l1_reason: "passed",
            l2_category: null, l2_sentiment: null, l2_confidence: null,
            l3_relevance: 0.75, l3_summary: "test", l3_reason: "relevant",
            final_status: "shown", failure_count: 0,
        });

        db.insertCrossValidationResult({
            post_id: "cv-post-1",
            primary_model: "llama3.1:8b",
            primary_score: 0.7,
            validator_model: "phi3:mini",
            validator_score: 0.8,
            agreement: true,
            disagreement_delta: 0.1,
        });

        const row = db.getCrossValidationForPost("cv-post-1");
        expect(row).not.toBeNull();
        expect(row!.primary_model).toBe("llama3.1:8b");
        expect(row!.validator_model).toBe("phi3:mini");
        expect(row!.agreement).toBe(1);
        expect(row!.disagreement_delta).toBeCloseTo(0.1);
    });

    // ── Test 2: No CV result → null returned ──

    it("#2: no CV result → getCrossValidationForPost returns null", () => {
        const post = samplePost("no-cv-post");
        db.insertPost(post);

        const row = db.getCrossValidationForPost("no-cv-post");
        expect(row).toBeNull();
    });

    // ── Test 3: Dissenting view stored and retrieved ──

    it("#3: insertDissentingView stores and retrieves correctly", () => {
        const post = samplePost("dv-post-1");
        db.insertPost(post);

        const dvId = db.insertDissentingView({
            post_id: "dv-post-1",
            trigger_reason: "disagreement",
            generated_by_model: "phi3:mini",
            checks: sampleChecksJson(),
            applicable_count: 2,
            has_alternative: true,
            alternative_interpretation: "Alternative view of the content",
            confidence: 0.7,
        });

        expect(dvId).toBeGreaterThan(0);

        const row = db.getDissentingViewForPost("dv-post-1");
        expect(row).not.toBeNull();
        expect(row!.trigger_reason).toBe("disagreement");
        expect(row!.generated_by_model).toBe("phi3:mini");
        expect(row!.applicable_count).toBe(2);
        expect(row!.has_alternative).toBe(1);
        expect(row!.confidence).toBeCloseTo(0.7);
    });

    // ── Test 4: filter_results extended columns accessible ──

    it("#4: filter_results extended columns accessible via getPostDetail", () => {
        const post = samplePost("ext-post");
        db.insertPost(post);
        db.insertFilterResult({
            post_id: "ext-post", cycle_id: "cycle-1",
            l1_passed: 1, l1_reason: "passed",
            l2_category: null, l2_sentiment: null, l2_confidence: null,
            l3_relevance: 0.8, l3_summary: "test", l3_reason: "relevant",
            final_status: "shown", failure_count: 0,
        });

        // Insert a real DV row so FK is satisfied
        const dvId = db.insertDissentingView({
            post_id: "ext-post",
            trigger_reason: "high_relevance",
            generated_by_model: "llama3.1:8b",
            checks: sampleChecksJson(),
            applicable_count: 2,
            has_alternative: true,
            alternative_interpretation: "alt",
            confidence: 0.5,
        });

        // Update the new Shell 9 columns
        const raw = db.getRawDatabase();
        raw.prepare(`
            UPDATE filter_results
            SET cross_validated = 1, validator_score = 0.75,
                disagreement_flag = 1, dissenting_view_id = ?
            WHERE post_id = ?
        `).run(dvId, "ext-post");

        const detail = db.getPostDetail("ext-post");
        expect(detail).not.toBeNull();
        expect(detail!.cross_validated).toBe(1);
        expect(detail!.validator_score).toBeCloseTo(0.75);
        expect(detail!.disagreement_flag).toBe(1);
        expect(detail!.dissenting_view_id).toBe(dvId);
    });

    // ── Test 5: getFeedPosts includes Shell 9 columns ──

    it("#5: getFeedPosts returns disagreement_flag and dissenting_view_id", () => {
        const post = samplePost("feed-post");
        db.insertPost(post);
        db.insertFilterResult({
            post_id: "feed-post", cycle_id: "cycle-1",
            l1_passed: 1, l1_reason: "passed",
            l2_category: null, l2_sentiment: null, l2_confidence: null,
            l3_relevance: 0.9, l3_summary: "test", l3_reason: "relevant",
            final_status: "shown", failure_count: 0,
        });

        // Insert a real DV row so FK is satisfied
        const dvId = db.insertDissentingView({
            post_id: "feed-post",
            trigger_reason: "high_relevance",
            generated_by_model: "llama3.1:8b",
            checks: sampleChecksJson(),
            applicable_count: 1,
            has_alternative: true,
            alternative_interpretation: "alt",
            confidence: 0.6,
        });

        const raw = db.getRawDatabase();
        raw.prepare(`
            UPDATE filter_results SET disagreement_flag = 1, dissenting_view_id = ?
            WHERE post_id = ?
        `).run(dvId, "feed-post");

        const posts = db.getFeedPosts({ page: 1, limit: 10, sort: "time" });
        expect(posts.length).toBeGreaterThan(0);
        const feedPost = posts.find(p => p.id === "feed-post");
        expect(feedPost).toBeDefined();
        expect(feedPost!.disagreement_flag).toBe(1);
        expect(feedPost!.dissenting_view_id).toBe(dvId);
    });

    // ── Test 6: Cross-validation FK constraint ──

    it("#6: cross_validation_results FK constraint enforced", () => {
        expect(() => db.insertCrossValidationResult({
            post_id: "nonexistent-post",
            primary_model: "m1",
            primary_score: 0.5,
            validator_model: "m2",
            validator_score: 0.5,
            agreement: true,
            disagreement_delta: 0,
        })).toThrow();
    });

    // ── Test 7: Dissenting view FK constraint ──

    it("#7: dissenting_views FK constraint enforced", () => {
        expect(() => db.insertDissentingView({
            post_id: "nonexistent-post",
            trigger_reason: "disagreement",
            generated_by_model: "m1",
            checks: "[]",
            applicable_count: 0,
            has_alternative: false,
            alternative_interpretation: null,
            confidence: null,
        })).toThrow();
    });

    // ── Test 8: Dissenting view checks must be valid JSON ──

    it("#8: dissenting_views checks must be valid JSON", () => {
        const post = samplePost("json-check-post");
        db.insertPost(post);

        expect(() => db.insertDissentingView({
            post_id: "json-check-post",
            trigger_reason: "high_relevance",
            generated_by_model: "llama3.1:8b",
            checks: "NOT JSON",
            applicable_count: 0,
            has_alternative: false,
            alternative_interpretation: null,
            confidence: null,
        })).toThrow();
    });

    // ── Test 9: Full flow: CV + DV stored and linked ──

    it("#9: full flow: CV + DV stored and linked to filter_results", () => {
        const post = samplePost("full-flow-post");
        db.insertPost(post);
        db.insertFilterResult({
            post_id: "full-flow-post", cycle_id: "cycle-1",
            l1_passed: 1, l1_reason: "passed",
            l2_category: "politics", l2_sentiment: null, l2_confidence: 0.8,
            l3_relevance: 0.85, l3_summary: "Political analysis", l3_reason: "relevant",
            final_status: "shown", failure_count: 0,
        });

        // Insert CV result
        db.insertCrossValidationResult({
            post_id: "full-flow-post",
            primary_model: "llama3.1:8b",
            primary_score: 0.85,
            validator_model: "phi3:mini",
            validator_score: 0.3,
            agreement: false,
            disagreement_delta: 0.55,
        });

        // Insert DV
        const dvId = db.insertDissentingView({
            post_id: "full-flow-post",
            trigger_reason: "disagreement",
            generated_by_model: "phi3:mini",
            checks: sampleChecksJson(),
            applicable_count: 2,
            has_alternative: true,
            alternative_interpretation: "Different perspective",
            confidence: 0.65,
        });

        // Update filter_results with CV data
        const raw = db.getRawDatabase();
        raw.prepare(`
            UPDATE filter_results
            SET cross_validated = 1, validator_score = 0.3,
                disagreement_flag = 1, dissenting_view_id = ?
            WHERE post_id = ?
        `).run(dvId, "full-flow-post");

        // Verify full chain
        const cv = db.getCrossValidationForPost("full-flow-post");
        const dv = db.getDissentingViewForPost("full-flow-post");
        const detail = db.getPostDetail("full-flow-post");

        expect(cv).not.toBeNull();
        expect(cv!.agreement).toBe(0); // false
        expect(dv).not.toBeNull();
        expect(dv!.applicable_count).toBe(2);
        expect(detail!.cross_validated).toBe(1);
        expect(detail!.disagreement_flag).toBe(1);
        expect(detail!.dissenting_view_id).toBe(dvId);
    });

    // ── Test 10: No DV → returns null ──

    it("#10: no dissenting view → returns null", () => {
        const post = samplePost("no-dv-post");
        db.insertPost(post);

        const dv = db.getDissentingViewForPost("no-dv-post");
        expect(dv).toBeNull();
    });
});
