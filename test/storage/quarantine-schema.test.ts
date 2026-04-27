// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 10 Module 0 — Quarantine Schema Tests
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseManager } from "../../src/storage/database.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function createTestDb(): { db: DatabaseManager; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "quarantine-schema-"));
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

function insertTestPost(db: DatabaseManager, id: string = "post_q1"): void {
    db.insertPost({
        id,
        platform: "twitter",
        author: { handle: "@testuser", displayName: "Test User" },
        content: { text: "Test post content for quarantine" },
        raw_url: "https://twitter.com/testuser/1",
        timestamps: { created: "2026-03-20T10:00:00Z", scraped: "2026-03-20T10:30:00Z" },
    } as any);
}

describe("Shell 10: quarantine_log table", () => {
    let db: DatabaseManager;
    let cleanup: () => void;

    beforeEach(() => {
        const t = createTestDb();
        db = t.db;
        cleanup = t.cleanup;
    });

    afterEach(() => cleanup());

    it("quarantine_log table exists after initialization", () => {
        const tables = db.getRawDatabase().prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='quarantine_log'"
        ).all() as Array<{ name: string }>;
        expect(tables).toHaveLength(1);
    });

    it("compound index idx_quarantine_created_level exists", () => {
        const indexes = db.getRawDatabase().prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_quarantine_created_level'"
        ).all();
        expect(indexes).toHaveLength(1);
    });

    it("partial index idx_quarantine_rescued exists", () => {
        const indexes = db.getRawDatabase().prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_quarantine_rescued'"
        ).all();
        expect(indexes).toHaveLength(1);
    });

    it("reason index idx_quarantine_reason exists", () => {
        const indexes = db.getRawDatabase().prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_quarantine_reason'"
        ).all();
        expect(indexes).toHaveLength(1);
    });

    it("insertQuarantine creates entry with correct fields", () => {
        insertTestPost(db);
        db.insertQuarantine("post_q1", "L1", "dedup", "Similar to post_x (0.97)", {
            l2_relevance: undefined,
            l2_category: undefined,
        });

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("post_q1") as Record<string, unknown>;

        expect(row).toBeTruthy();
        expect(row.filter_level).toBe("L1");
        expect(row.rejection_reason).toBe("dedup");
        expect(row.rejection_detail).toBe("Similar to post_x (0.97)");
        expect(row.rescued).toBe(0);
        expect(row.rescued_at).toBeNull();
    });

    it("insertQuarantine with L3 data stores all extra fields", () => {
        insertTestPost(db);
        db.insertQuarantine("post_q1", "L3", "below_threshold", "Relevance: 0.15", {
            l3_relevance: 0.15,
            l3_summary: "Post about cooking",
            l2_category: "nazor",
            values_applied: '["epistemic_humility"]',
        });

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("post_q1") as Record<string, unknown>;

        expect(row.l3_relevance).toBeCloseTo(0.15);
        expect(row.l3_summary).toBe("Post about cooking");
        expect(row.l2_category).toBe("nazor");
        expect(row.values_applied).toBe('["epistemic_humility"]');
    });

    it("insertQuarantine with NULL optional fields works", () => {
        insertTestPost(db);
        db.insertQuarantine("post_q1", "L1", "blocklist_account");

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("post_q1") as Record<string, unknown>;

        expect(row).toBeTruthy();
        expect(row.rejection_detail).toBeNull();
        expect(row.l2_relevance).toBeNull();
        expect(row.l3_relevance).toBeNull();
    });

    it("filter_level CHECK constraint rejects invalid values", () => {
        insertTestPost(db);
        expect(() => {
            db.getRawDatabase().prepare(
                "INSERT INTO quarantine_log (post_id, filter_level, rejection_reason) VALUES (?, ?, ?)"
            ).run("post_q1", "L4", "invalid");
        }).toThrow();
    });

    it("migration is idempotent (re-initialize does not fail)", () => {
        // Re-initialize should not throw (all CREATE IF NOT EXISTS)
        expect(() => db.initialize()).not.toThrow();
    });

    it("rescueQuarantinePost sets rescued=true and rescued_at", () => {
        insertTestPost(db);
        db.insertQuarantine("post_q1", "L2", "spam", "Category: spam");

        const entry = db.getRawDatabase().prepare(
            "SELECT id FROM quarantine_log WHERE post_id = ?"
        ).get("post_q1") as { id: number };

        const result = db.rescueQuarantinePost(entry.id);
        expect(result.postId).toBe("post_q1");

        const updated = db.getRawDatabase().prepare(
            "SELECT rescued, rescued_at FROM quarantine_log WHERE id = ?"
        ).get(entry.id) as { rescued: number; rescued_at: string };
        expect(updated.rescued).toBe(1);
        expect(updated.rescued_at).toBeTruthy();
    });

    it("rescueQuarantinePost throws for nonexistent entry", () => {
        expect(() => db.rescueQuarantinePost(99999)).toThrow("not found");
    });

    it("cleanupQuarantine deletes old non-rescued, keeps rescued", () => {
        insertTestPost(db, "post_old");
        insertTestPost(db, "post_rescued");
        insertTestPost(db, "post_new");

        // Insert old non-rescued entry
        db.getRawDatabase().prepare(`
            INSERT INTO quarantine_log (post_id, filter_level, rejection_reason, rescued, created_at)
            VALUES ('post_old', 'L1', 'dedup', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-60 days'))
        `).run();

        // Insert old rescued entry
        db.getRawDatabase().prepare(`
            INSERT INTO quarantine_log (post_id, filter_level, rejection_reason, rescued, created_at)
            VALUES ('post_rescued', 'L2', 'spam', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-60 days'))
        `).run();

        // Insert new non-rescued entry
        db.insertQuarantine("post_new", "L1", "language");

        const result = db.cleanupQuarantine(30);
        expect(result.deleted).toBe(1);

        const remaining = db.getRawDatabase().prepare(
            "SELECT post_id FROM quarantine_log ORDER BY post_id"
        ).all() as Array<{ post_id: string }>;
        expect(remaining).toHaveLength(2);
        expect(remaining.map(r => r.post_id)).toContain("post_rescued");
        expect(remaining.map(r => r.post_id)).toContain("post_new");
    });

    it("getQuarantineStats returns correct aggregation", () => {
        insertTestPost(db, "p1");
        insertTestPost(db, "p2");
        insertTestPost(db, "p3");

        db.insertQuarantine("p1", "L1", "dedup");
        db.insertQuarantine("p2", "L2", "spam");
        db.insertQuarantine("p3", "L3", "below_threshold");

        const stats = db.getQuarantineStats();
        expect(stats.total).toBe(3);
        expect(stats.by_level.L1).toBe(1);
        expect(stats.by_level.L2).toBe(1);
        expect(stats.by_level.L3).toBe(1);
        expect(stats.by_reason.dedup).toBe(1);
        expect(stats.rescued_count).toBe(0);
    });

    it("getQuarantineList with tab=review excludes technical L1", () => {
        insertTestPost(db, "p_dedup");
        insertTestPost(db, "p_kw");
        insertTestPost(db, "p_l2");

        db.insertQuarantine("p_dedup", "L1", "dedup");
        db.insertQuarantine("p_kw", "L1", "blocklist_keyword");
        db.insertQuarantine("p_l2", "L2", "spam");

        const result = db.getQuarantineList({
            tab: "review", page: 1, per_page: 20, sort: "newest",
        });
        expect(result.total).toBe(2);
        const ids = result.items.map(i => i.post_id);
        expect(ids).toContain("p_kw");
        expect(ids).toContain("p_l2");
        expect(ids).not.toContain("p_dedup");
    });

    it("getQuarantineList with tab=technical returns only technical L1", () => {
        insertTestPost(db, "p_dedup");
        insertTestPost(db, "p_kw");
        insertTestPost(db, "p_l2");

        db.insertQuarantine("p_dedup", "L1", "dedup");
        db.insertQuarantine("p_kw", "L1", "blocklist_keyword");
        db.insertQuarantine("p_l2", "L2", "spam");

        const result = db.getQuarantineList({
            tab: "technical", page: 1, per_page: 20, sort: "newest",
        });
        expect(result.total).toBe(1);
        expect(result.items[0].post_id).toBe("p_dedup");
    });

    it("getQuarantineBadgeCount returns review-worthy only", () => {
        insertTestPost(db, "p1");
        insertTestPost(db, "p2");
        insertTestPost(db, "p3");
        insertTestPost(db, "p4");

        db.insertQuarantine("p1", "L1", "dedup");       // technical, NOT badge
        db.insertQuarantine("p2", "L1", "language");     // technical, NOT badge
        db.insertQuarantine("p3", "L2", "spam");         // review, YES badge
        db.insertQuarantine("p4", "L3", "below_threshold"); // review, YES badge

        const count = db.getQuarantineBadgeCount();
        expect(count).toBe(2);
    });

    it("getQuarantineList pagination works correctly", () => {
        for (let i = 0; i < 5; i++) {
            insertTestPost(db, `p${i}`);
            db.insertQuarantine(`p${i}`, "L2", "spam");
        }

        const page1 = db.getQuarantineList({
            tab: "all", page: 1, per_page: 2, sort: "newest",
        });
        expect(page1.total).toBe(5);
        expect(page1.items).toHaveLength(2);

        const page3 = db.getQuarantineList({
            tab: "all", page: 3, per_page: 2, sort: "newest",
        });
        expect(page3.items).toHaveLength(1);
    });
});
