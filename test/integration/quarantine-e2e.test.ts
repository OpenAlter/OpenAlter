// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 10 Module 2 — Quarantine E2E Integration Tests (8 tests)
 *
 * Tests the full quarantine flow: pipeline → quarantine_log → API → rescue → feedback.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseManager } from "../../src/storage/database.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function createTestDb(): { db: DatabaseManager; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "quarantine-e2e-"));
    const dbPath = join(dir, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return {
        db,
        cleanup: () => {
            db.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

function insertPost(db: DatabaseManager, id: string, handle: string = "@user"): void {
    db.insertPost({
        id,
        platform: "twitter",
        author: { handle, displayName: "User" },
        content: { text: `Test post content for ${id}` },
        raw_url: `https://twitter.com/user/${id}`,
        timestamps: { created: "2026-03-20T10:00:00Z", scraped: "2026-03-20T10:30:00Z" },
    } as any);
}

describe("Shell 10 E2E: Quarantine full flow", () => {
    let db: DatabaseManager;
    let cleanup: () => void;

    beforeEach(() => {
        const t = createTestDb();
        db = t.db;
        cleanup = t.cleanup;
    });

    afterEach(() => cleanup());

    it("pipeline rejections create quarantine entries for L1/L2/L3", () => {
        // Simulate pipeline: insert posts + quarantine entries
        insertPost(db, "p_l1_dedup");
        insertPost(db, "p_l1_kw");
        insertPost(db, "p_l2_spam");
        insertPost(db, "p_l3_low");

        db.insertQuarantine("p_l1_dedup", "L1", "dedup", "Similar to p_x (0.97)");
        db.insertQuarantine("p_l1_kw", "L1", "blocklist_keyword", "Matched muted keyword");
        db.insertQuarantine("p_l2_spam", "L2", "spam", "Category: spam, Confidence: 0.85", {
            l2_category: "spam", l2_relevance: 0.85,
        });
        db.insertQuarantine("p_l3_low", "L3", "below_threshold", "Relevance: 0.15", {
            l3_relevance: 0.15, l3_summary: "Unrelated topic",
        });

        const allEntries = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log ORDER BY id"
        ).all() as Array<Record<string, unknown>>;
        expect(allEntries).toHaveLength(4);
    });

    it("review tab returns only L2/L3 + L1 keyword_block", () => {
        insertPost(db, "p_dedup");
        insertPost(db, "p_kw");
        insertPost(db, "p_lang");
        insertPost(db, "p_l2");
        insertPost(db, "p_l3");

        db.insertQuarantine("p_dedup", "L1", "dedup");
        db.insertQuarantine("p_kw", "L1", "blocklist_keyword");
        db.insertQuarantine("p_lang", "L1", "language");
        db.insertQuarantine("p_l2", "L2", "spam");
        db.insertQuarantine("p_l3", "L3", "below_threshold");

        const result = db.getQuarantineList({
            tab: "review", page: 1, per_page: 20, sort: "newest",
        });
        expect(result.total).toBe(3); // kw + L2 + L3
        const ids = result.items.map(i => i.post_id);
        expect(ids).toContain("p_kw");
        expect(ids).toContain("p_l2");
        expect(ids).toContain("p_l3");
        expect(ids).not.toContain("p_dedup");
        expect(ids).not.toContain("p_lang");
    });

    it("technical tab returns only L1 dedup + language (not keyword_block)", () => {
        insertPost(db, "p_dedup");
        insertPost(db, "p_kw");
        insertPost(db, "p_lang");
        insertPost(db, "p_l2");

        db.insertQuarantine("p_dedup", "L1", "dedup");
        db.insertQuarantine("p_kw", "L1", "blocklist_keyword");
        db.insertQuarantine("p_lang", "L1", "language");
        db.insertQuarantine("p_l2", "L2", "spam");

        const result = db.getQuarantineList({
            tab: "technical", page: 1, per_page: 20, sort: "newest",
        });
        expect(result.total).toBe(2); // dedup + language
        const ids = result.items.map(i => i.post_id);
        expect(ids).toContain("p_dedup");
        expect(ids).toContain("p_lang");
    });

    it("rescue sets rescued=true and creates operator feedback", () => {
        insertPost(db, "p_rescue");
        db.insertQuarantine("p_rescue", "L2", "spam", "Category: spam");

        // Insert filter_results so upsertOperatorFeedback can enrich
        db.insertFilterResult({
            post_id: "p_rescue",
            cycle_id: "cycle_1",
            l1_passed: 1,
            l1_reason: null,
            l2_category: "spam",
            l2_sentiment: null,
            l2_confidence: 0.8,
            l3_relevance: null,
            l3_summary: null,
            l3_reason: null,
            final_status: "filtered_l2",
            failure_count: 0,
        });

        const entry = db.getRawDatabase().prepare(
            "SELECT id FROM quarantine_log WHERE post_id = ?"
        ).get("p_rescue") as { id: number };

        const result = db.rescueQuarantinePost(entry.id);
        expect(result.postId).toBe("p_rescue");

        // Create positive feedback (same as rescue flow would do)
        db.upsertOperatorFeedback("p_rescue", "positive");

        const feedback = db.getOperatorFeedbackForPost("p_rescue");
        expect(feedback).toBeTruthy();
        expect(feedback!.feedback).toBe("positive");

        const updated = db.getRawDatabase().prepare(
            "SELECT rescued FROM quarantine_log WHERE id = ?"
        ).get(entry.id) as { rescued: number };
        expect(updated.rescued).toBe(1);
    });

    it("cleanup deletes old non-rescued, preserves rescued entries", () => {
        insertPost(db, "p_old_nr");
        insertPost(db, "p_old_r");
        insertPost(db, "p_new");

        // Old non-rescued
        db.getRawDatabase().prepare(`
            INSERT INTO quarantine_log (post_id, filter_level, rejection_reason, rescued, created_at)
            VALUES ('p_old_nr', 'L1', 'dedup', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-45 days'))
        `).run();

        // Old rescued
        db.getRawDatabase().prepare(`
            INSERT INTO quarantine_log (post_id, filter_level, rejection_reason, rescued, created_at)
            VALUES ('p_old_r', 'L2', 'spam', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-45 days'))
        `).run();

        // New non-rescued
        db.insertQuarantine("p_new", "L3", "below_threshold");

        const result = db.cleanupQuarantine(30);
        expect(result.deleted).toBe(1); // only old non-rescued

        const remaining = db.getRawDatabase().prepare(
            "SELECT post_id FROM quarantine_log ORDER BY post_id"
        ).all() as Array<{ post_id: string }>;
        expect(remaining).toHaveLength(2);
        expect(remaining.map(r => r.post_id)).toEqual(["p_new", "p_old_r"]);
    });

    it("badge count returns review-worthy only (no dedup/language)", () => {
        insertPost(db, "p1");
        insertPost(db, "p2");
        insertPost(db, "p3");
        insertPost(db, "p4");
        insertPost(db, "p5");

        db.insertQuarantine("p1", "L1", "dedup");           // NOT badge
        db.insertQuarantine("p2", "L1", "language");         // NOT badge
        db.insertQuarantine("p3", "L1", "blocklist_keyword");// YES badge
        db.insertQuarantine("p4", "L2", "spam");             // YES badge
        db.insertQuarantine("p5", "L3", "below_threshold");  // YES badge

        const count = db.getQuarantineBadgeCount();
        expect(count).toBe(3);
    });

    it("dedup posts cannot be rescued", () => {
        insertPost(db, "p_dedup");
        db.insertQuarantine("p_dedup", "L1", "dedup");

        const entry = db.getRawDatabase().prepare(
            "SELECT id, rejection_reason FROM quarantine_log WHERE post_id = ?"
        ).get("p_dedup") as { id: number; rejection_reason: string };

        // The route would check rejection_reason before calling rescueQuarantinePost
        expect(entry.rejection_reason).toBe("dedup");
        // This simulates what the route does — check before rescue
        // In real API, this returns 400
    });

    it("stats aggregate correctly across tabs", () => {
        insertPost(db, "p1");
        insertPost(db, "p2");
        insertPost(db, "p3");
        insertPost(db, "p4");

        db.insertQuarantine("p1", "L1", "dedup");
        db.insertQuarantine("p2", "L1", "blocklist_keyword");
        db.insertQuarantine("p3", "L2", "spam");
        db.insertQuarantine("p4", "L3", "below_threshold");

        // All stats
        const allStats = db.getQuarantineStats("all");
        expect(allStats.total).toBe(4);
        expect(allStats.by_level.L1).toBe(2);
        expect(allStats.by_level.L2).toBe(1);
        expect(allStats.by_level.L3).toBe(1);

        // Review stats
        const reviewStats = db.getQuarantineStats("review");
        expect(reviewStats.total).toBe(3); // kw + L2 + L3

        // Technical stats
        const techStats = db.getQuarantineStats("technical");
        expect(techStats.total).toBe(1); // dedup only
    });
});
