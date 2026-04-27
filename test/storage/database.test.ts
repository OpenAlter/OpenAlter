// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 1 — Database Manager Tests
 * 31 tests covering PRAGMAs, CRUD, FK enforcement, BLOB round-trip,
 * WAL concurrent access, and all acceptance criteria.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type {
    FilterResult,
    CycleMetrics,
    AuditLogEntry,
} from "../../src/storage/database.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ── Helpers ───────────────────────────────────────────────────

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDbManager(dir?: string): { db: DatabaseManager; dir: string } {
    const d = dir ?? makeTmpDir();
    const dbPath = join(d, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return { db, dir: d };
}

function samplePost(overrides?: Partial<NormalizedPost>): NormalizedPost {
    return {
        id: overrides?.id ?? `post-${randomUUID()}`,
        platform: "twitter",
        author: {
            handle: "testuser",
            displayName: "Test User",
        },
        content: {
            text: "Hello world, this is a test post.",
            lang: "en",
        },
        media: undefined,
        metrics: { likes: 10, reposts: 2, replies: 1 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
        ...overrides,
    };
}

function sampleFilterResult(
    postId: string,
    overrides?: Partial<FilterResult>,
): FilterResult {
    return {
        post_id: postId,
        cycle_id: "cycle-001",
        l1_passed: 1,
        l1_reason: "passed",
        l2_category: null,
        l2_sentiment: null,
        l2_confidence: null,
        l3_relevance: null,
        l3_summary: null,
        l3_reason: null,
        final_status: "shown",
        failure_count: 0,
        ...overrides,
    };
}

// ── Tests ─────────────────────────────────────────────────────

describe("DatabaseManager", () => {
    let db: DatabaseManager;
    let testDir: string;

    beforeEach(() => {
        const result = makeDbManager();
        db = result.db;
        testDir = result.dir;
    });

    afterEach(() => {
        try {
            db.close();
        } catch {
            /* already closed */
        }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── PRAGMAs (Tests 1-3) ───────────────────────────────

    it("Test 1: WAL mode is active after initialize()", () => {
        const raw = db.getRawDatabase();
        const result = raw.pragma("journal_mode") as Array<{
            journal_mode: string;
        }>;
        expect(result[0].journal_mode).toBe("wal");
    });

    it("Test 2: Foreign keys are ON", () => {
        const raw = db.getRawDatabase();
        const result = raw.pragma("foreign_keys") as Array<{
            foreign_keys: number;
        }>;
        expect(result[0].foreign_keys).toBe(1);
    });

    it("Test 3: busy_timeout is set to 5000", () => {
        const raw = db.getRawDatabase();
        const result = raw.pragma("busy_timeout") as Array<{
            timeout: number;
        }>;
        expect(result[0].timeout).toBe(5000);
    });

    // ── Schema (Tests 4-5) ────────────────────────────────

    it("Test 4: All tables are created (Shell 15: +mobile_devices, +feed_version)", () => {
        const raw = db.getRawDatabase();
        const tables = raw
            .prepare(
                `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
            )
            .all() as Array<{ name: string }>;
        const names = tables.map((t) => t.name).sort();
        expect(names).toEqual([
            "audit_log",
            "comments",
            "cross_validation_results",
            "cycle_metrics",
            "dissenting_views",
            "embeddings",
            "feed_version",
            "feedback",
            "feedback_embeddings",
            "filter_results",
            "interest_profile",
            "list_members",
            "mobile_devices",
            "onboarding_seeds",
            "operator_feedback",
            "outbound_audit",
            "outbound_queue",
            "posts",
            "quarantine_log",
            "scheduler_state",
            "source_priorities",
            "write_audit_log",
        ]);
    });

    it("Test 5: All indexes are created", () => {
        const raw = db.getRawDatabase();
        const indexes = raw
            .prepare(
                `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name`,
            )
            .all() as Array<{ name: string }>;
        // Shell 15 adds: idx_mobile_devices_active_prefix,
        // idx_mobile_devices_unique_active_name, idx_filter_results_shown_version
        // Shell 17 adds: idx_onboarding_seeds_archetype
        expect(indexes.length).toBe(32);
        const names = indexes.map((i) => i.name);
        expect(names).toContain("idx_posts_platform");
        expect(names).toContain("idx_posts_scraped_at");
        expect(names).toContain("idx_posts_created_at");
        expect(names).toContain("idx_filter_results_cycle");
        expect(names).toContain("idx_filter_results_status");
        expect(names).toContain("idx_embeddings_created");
        expect(names).toContain("idx_audit_log_actor");
        expect(names).toContain("idx_audit_log_action");
        expect(names).toContain("idx_audit_log_created");
        // Shell 3 indexes
        expect(names).toContain("idx_feedback_post");
        expect(names).toContain("idx_feedback_created");
    });

    // ── Posts (Tests 6-9) ─────────────────────────────────

    it("Test 6: insertPost + getPost round-trip", () => {
        const post = samplePost({ id: "test-post-1" });
        db.insertPost(post);
        const stored = db.getPost("test-post-1");
        expect(stored).not.toBeNull();
        expect(stored!.id).toBe("test-post-1");
        expect(stored!.platform).toBe("twitter");
        expect(stored!.author_handle).toBe("testuser");
        expect(stored!.author_display_name).toBe("Test User");
        expect(stored!.content_text).toBe(
            "Hello world, this is a test post.",
        );
        expect(stored!.content_lang).toBe("en");
        expect(stored!.raw_url).toBe(
            "https://twitter.com/testuser/status/123",
        );
        expect(stored!.metrics_likes).toBe(10);
        expect(stored!.metrics_reposts).toBe(2);
        expect(stored!.metrics_replies).toBe(1);
        expect(stored!.inserted_at).toBeTruthy();
    });

    it("Test 7: postExists — existing post returns true", () => {
        const post = samplePost({ id: "exists-test" });
        db.insertPost(post);
        expect(db.postExists("exists-test")).toBe(true);
    });

    it("Test 8: postExists — nonexistent returns false", () => {
        expect(db.postExists("nonexistent-id")).toBe(false);
    });

    it("Test 9: Duplicate post ID — silent skip (INSERT OR IGNORE)", () => {
        const post = samplePost({
            id: "dup-test",
            content: { text: "Original text", lang: "en" },
        });
        db.insertPost(post);

        // Second insert with different content — should be silently ignored
        const post2 = samplePost({
            id: "dup-test",
            content: { text: "Modified text", lang: "cs" },
        });
        // Should NOT throw
        expect(() => db.insertPost(post2)).not.toThrow();

        // Original data preserved
        const stored = db.getPost("dup-test");
        expect(stored!.content_text).toBe("Original text");
        expect(stored!.content_lang).toBe("en");
    });

    // ── Filter Results (Tests 10-16) ──────────────────────

    it("Test 10: insertFilterResult with valid post_id", () => {
        const post = samplePost({ id: "fr-test-1" });
        db.insertPost(post);
        const fr = sampleFilterResult("fr-test-1");
        expect(() => db.insertFilterResult(fr)).not.toThrow();
    });

    it("Test 11: FK enforcement — nonexistent post_id throws", () => {
        const fr = sampleFilterResult("nonexistent-post");
        expect(() => db.insertFilterResult(fr)).toThrow();
    });

    it("Test 12: updateFilterResult — partial update", () => {
        const post = samplePost({ id: "update-test" });
        db.insertPost(post);
        db.insertFilterResult(
            sampleFilterResult("update-test", {
                final_status: "unprocessed",
            }),
        );

        db.updateFilterResult("update-test", { final_status: "shown" });

        const results = db.getFilterResultsForCycle("cycle-001");
        const updated = results.find((r) => r.post_id === "update-test");
        expect(updated!.final_status).toBe("shown");
    });

    it("Test 13: getFilterResultsForCycle — filters by cycle", () => {
        // Insert 3 posts in cycle-A, 1 in cycle-B
        for (let i = 0; i < 3; i++) {
            const post = samplePost({ id: `cycle-a-${i}` });
            db.insertPost(post);
            db.insertFilterResult(
                sampleFilterResult(`cycle-a-${i}`, { cycle_id: "cycle-A" }),
            );
        }
        const postB = samplePost({ id: "cycle-b-0" });
        db.insertPost(postB);
        db.insertFilterResult(
            sampleFilterResult("cycle-b-0", { cycle_id: "cycle-B" }),
        );

        const resultsA = db.getFilterResultsForCycle("cycle-A");
        expect(resultsA.length).toBe(3);
        const resultsB = db.getFilterResultsForCycle("cycle-B");
        expect(resultsB.length).toBe(1);
    });

    it("Test 14: getShownPosts — returns only shown, with JOIN", () => {
        // 2 shown, 1 filtered
        for (let i = 0; i < 2; i++) {
            const post = samplePost({ id: `shown-${i}` });
            db.insertPost(post);
            db.insertFilterResult(
                sampleFilterResult(`shown-${i}`, { final_status: "shown" }),
            );
        }
        const filtered = samplePost({ id: "filtered-0" });
        db.insertPost(filtered);
        db.insertFilterResult(
            sampleFilterResult("filtered-0", {
                final_status: "filtered_l1",
            }),
        );

        const shown = db.getShownPosts(10, 0);
        expect(shown.length).toBe(2);
        // Verify JOIN — PostWithResult has both post and filter fields
        expect(shown[0].author_handle).toBe("testuser");
        expect(shown[0].final_status).toBe("shown");
    });

    it("Test 15: getRetryablePosts — returns unprocessed with failure_count < max", () => {
        // Posts with failure_count 0, 1, 2 (all < 3 → retryable)
        for (let i = 0; i < 3; i++) {
            const post = samplePost({ id: `retry-${i}` });
            db.insertPost(post);
            db.insertFilterResult(
                sampleFilterResult(`retry-${i}`, {
                    final_status: "unprocessed",
                    failure_count: i,
                }),
            );
        }
        // Post with failure_count = 3 → NOT retryable
        const tooMany = samplePost({ id: "retry-3" });
        db.insertPost(tooMany);
        db.insertFilterResult(
            sampleFilterResult("retry-3", {
                final_status: "unprocessed",
                failure_count: 3,
            }),
        );

        const retryable = db.getRetryablePosts(3);
        expect(retryable.length).toBe(3);
        // All returned should have failure_count < 3
        for (const r of retryable) {
            expect(r.failure_count).toBeLessThan(3);
        }
    });

    it("Test 16: incrementFailureCount — monotonic increment", () => {
        const post = samplePost({ id: "inc-test" });
        db.insertPost(post);
        db.insertFilterResult(
            sampleFilterResult("inc-test", {
                final_status: "unprocessed",
                failure_count: 0,
            }),
        );

        db.incrementFailureCount("inc-test");
        let result = db.getFilterResultsForCycle("cycle-001").find(
            (r) => r.post_id === "inc-test",
        );
        expect(result!.failure_count).toBe(1);

        db.incrementFailureCount("inc-test");
        result = db.getFilterResultsForCycle("cycle-001").find(
            (r) => r.post_id === "inc-test",
        );
        expect(result!.failure_count).toBe(2);
    });

    // ── getFilterResult (Tests 28-29 — Module 8) ──────────

    it("Test 28 (M8): getFilterResult — returns correct row for existing post", () => {
        const post = samplePost({ id: "gfr-test-1" });
        db.insertPost(post);
        db.insertFilterResult(
            sampleFilterResult("gfr-test-1", {
                cycle_id: "cycle-gfr",
                final_status: "shown",
                l2_category: "zprava",
                l2_confidence: 0.85,
                failure_count: 2,
            }),
        );

        const result = db.getFilterResult("gfr-test-1");
        expect(result).not.toBeNull();
        expect(result!.post_id).toBe("gfr-test-1");
        expect(result!.cycle_id).toBe("cycle-gfr");
        expect(result!.final_status).toBe("shown");
        expect(result!.l2_category).toBe("zprava");
        expect(result!.l2_confidence).toBeCloseTo(0.85);
        expect(result!.failure_count).toBe(2);
    });

    it("Test 29 (M8): getFilterResult — returns null for non-existent post", () => {
        const result = db.getFilterResult("nonexistent-post");
        expect(result).toBeNull();
    });

    // ── Embeddings (Tests 17-19) ──────────────────────────

    it("Test 17: insertEmbedding with Float32Array", () => {
        const post = samplePost({ id: "embed-1" });
        db.insertPost(post);
        const vector = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]);
        expect(() =>
            db.insertEmbedding("embed-1", vector, "nomic-embed-text"),
        ).not.toThrow();
    });

    it("Test 18: Embedding BLOB round-trip — byte-level integrity (768 dims)", () => {
        const post = samplePost({ id: "rt-embed" });
        db.insertPost(post);

        // Create 768-dim vector with known values
        const original = new Float32Array(768);
        for (let i = 0; i < 768; i++) {
            original[i] = Math.sin(i * 0.01) * 100; // Deterministic, varied values
        }

        db.insertEmbedding("rt-embed", original, "nomic-embed-text");

        const results = db.getRecentEmbeddings(30);
        expect(results.length).toBe(1);
        expect(results[0].postId).toBe("rt-embed");

        const restored = results[0].vector;
        expect(restored.length).toBe(768);

        // Byte-level integrity check at specific indices
        for (const idx of [0, 1, 100, 383, 500, 767]) {
            expect(restored[idx]).toBeCloseTo(original[idx], 5);
        }
    });

    it("Test 19: getRecentEmbeddings — window filtering", () => {
        // Insert 2 posts with embeddings (they'll have "now" timestamps)
        for (let i = 0; i < 2; i++) {
            const post = samplePost({ id: `recent-${i}` });
            db.insertPost(post);
            db.insertEmbedding(
                `recent-${i}`,
                new Float32Array([1, 2, 3]),
                "nomic-embed-text",
            );
        }

        // Insert 1 old embedding (backdate via raw SQL)
        const oldPost = samplePost({ id: "old-embed" });
        db.insertPost(oldPost);
        db.insertEmbedding(
            "old-embed",
            new Float32Array([4, 5, 6]),
            "nomic-embed-text",
        );
        // Manually backdate
        db.getRawDatabase().exec(`
            UPDATE embeddings SET created_at = '2025-01-01T00:00:00.000Z'
            WHERE post_id = 'old-embed'
        `);

        const recent = db.getRecentEmbeddings(7);
        expect(recent.length).toBe(2);
        const ids = recent.map((r) => r.postId);
        expect(ids).not.toContain("old-embed");
    });

    // ── Cycle Metrics (Tests 20-21) ────────────────────────

    it("Test 20: insertCycleMetrics + getRecentCycleMetrics", () => {
        const metrics: CycleMetrics = {
            cycle_id: "cycle-test-1",
            total_scraped: 100,
            passed_l1: 80,
            passed_l2: 50,
            passed_l3: 30,
            final_shown: 25,
            unprocessed_count: 5,
            failed_permanently_count: 2,
            retry_count: 3,
            validation_failure_count: 1,
            l2_avg_confidence: 0.75,
            l3_avg_relevance: 0.6,
            processing_time_ms: 15000,
        };
        db.insertCycleMetrics(metrics);

        const result = db.getRecentCycleMetrics(1);
        expect(result.length).toBe(1);
        expect(result[0].cycle_id).toBe("cycle-test-1");
        expect(result[0].total_scraped).toBe(100);
        expect(result[0].passed_l1).toBe(80);
        expect(result[0].final_shown).toBe(25);
        expect(result[0].l2_avg_confidence).toBeCloseTo(0.75);
    });

    it("Test 21: getRecentCycleMetrics(5) — returns last 5 of 7", () => {
        for (let i = 0; i < 7; i++) {
            db.insertCycleMetrics({
                cycle_id: `cycle-${i}`,
                total_scraped: i * 10,
                passed_l1: i * 8,
                passed_l2: i * 5,
                passed_l3: i * 3,
                final_shown: i * 2,
                unprocessed_count: 0,
                failed_permanently_count: 0,
                retry_count: 0,
                validation_failure_count: 0,
                l2_avg_confidence: null,
                l3_avg_relevance: null,
                processing_time_ms: null,
            });
        }

        const recent = db.getRecentCycleMetrics(5);
        expect(recent.length).toBe(5);
    });

    // ── Audit Log (Tests 22-26) ───────────────────────────

    it("Test 22: insertAuditLog", () => {
        const entry: AuditLogEntry = {
            actor: "system",
            action: "cycle_start",
            target: "pipeline",
            metadata: '{"key":"value"}',
        };
        expect(() => db.insertAuditLog(entry)).not.toThrow();

        const raw = db.getRawDatabase();
        const rows = raw.prepare(`SELECT * FROM audit_log`).all() as Array<{
            actor: string;
            action: string;
            target: string;
            metadata: string;
        }>;
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("system");
        expect(rows[0].action).toBe("cycle_start");
        expect(rows[0].target).toBe("pipeline");
    });

    it("Test 23: Audit log append-only — no update/delete methods exist", () => {
        // TypeScript-level API check: DatabaseManager has no updateAuditLog or deleteAuditLog
        const proto = Object.getOwnPropertyNames(
            Object.getPrototypeOf(db),
        );
        expect(proto).not.toContain("updateAuditLog");
        expect(proto).not.toContain("deleteAuditLog");
    });

    it("Test 24: CHECK constraint — invalid JSON in metadata throws", () => {
        expect(() =>
            db.insertAuditLog({
                actor: "system",
                action: "cycle_start",
                metadata: "this is not json",
            }),
        ).toThrow();
    });

    it("Test 25: CHECK constraint — valid JSON in metadata works", () => {
        expect(() =>
            db.insertAuditLog({
                actor: "system",
                action: "cycle_start",
                metadata: '{"valid": true}',
            }),
        ).not.toThrow();
    });

    it("Test 26: CHECK constraint — invalid JSON in media_json throws", () => {
        const post = samplePost({ id: "bad-media" });
        // Use raw SQL to bypass NormalizedPost mapping
        const raw = db.getRawDatabase();
        expect(() =>
            raw
                .prepare(
                    `INSERT INTO posts (id, platform, author_handle, content_text, raw_url, created_at, scraped_at, media_json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    "bad-media",
                    "twitter",
                    "test",
                    "text",
                    "https://example.com",
                    "2026-01-01T00:00:00Z",
                    "2026-01-01T00:00:00Z",
                    "not valid json",
                ),
        ).toThrow();
    });

    // ── WAL Concurrent Access (Test 27) ───────────────────

    it("Test 27: Concurrent read during write — WAL mode", async () => {
        // In WAL mode, readers should not block writers and vice versa
        const post = samplePost({ id: "wal-test" });
        db.insertPost(post);

        // Open a second connection to the same DB
        const BetterSqlite3 = (await import("better-sqlite3")).default;
        const db2 = new BetterSqlite3(join(testDir, "test.db"), {
            readonly: true,
        });

        // Write in connection 1
        const post2 = samplePost({ id: "wal-test-2" });
        db.insertPost(post2);

        // Read in connection 2 — should succeed (WAL mode)
        const row = db2
            .prepare(`SELECT * FROM posts WHERE id = ?`)
            .get("wal-test") as { id: string } | undefined;
        expect(row).toBeTruthy();
        expect(row!.id).toBe("wal-test");

        db2.close();
    });

    // ── Maintenance (Tests 28-30) ─────────────────────────

    it("Test 28: vacuum() on non-empty DB", () => {
        const post = samplePost({ id: "vacuum-test" });
        db.insertPost(post);
        expect(() => db.vacuum()).not.toThrow();
    });

    it("Test 29: getStats() — correct counts and non-zero size", () => {
        db.insertPost(samplePost({ id: "s1" }));
        db.insertPost(samplePost({ id: "s2" }));
        db.insertFilterResult(sampleFilterResult("s1"));
        db.insertAuditLog({ actor: "system", action: "cycle_start" });

        const stats = db.getStats();
        expect(stats.posts).toBe(2);
        expect(stats.filter_results).toBe(1);
        expect(stats.embeddings).toBe(0);
        expect(stats.audit_log).toBe(1);
        expect(stats.cycle_metrics).toBe(0);
        expect(stats.db_size_bytes).toBeGreaterThan(0);
    });

    it("Test 30: close() — subsequent operations throw", () => {
        db.close();
        expect(() => db.insertPost(samplePost())).toThrow(
            /database is closed/i,
        );
    });

    // ── Directory Creation (Test 31) ──────────────────────

    it("Test 31: Directory creation — creates parent dir if missing", () => {
        const deepDir = join(testDir, "a", "b", "c");
        expect(existsSync(deepDir)).toBe(false);

        const deepDb = new DatabaseManager(join(deepDir, "nested.db"));
        deepDb.initialize();

        expect(existsSync(deepDir)).toBe(true);

        deepDb.close();
    });
});
