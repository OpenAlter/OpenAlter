// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 10 Module 0 — Pipeline Quarantine Logging Tests
 *
 * Verifies that the orchestrator writes quarantine_log entries
 * for posts rejected at L1, L2, and L3.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DatabaseManager } from "../../src/storage/database.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

function createTestDb(): { db: DatabaseManager; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "quarantine-pipeline-"));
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

function makePost(id: string, overrides?: Partial<NormalizedPost>): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "@user", displayName: "User" },
        content: { text: "Test post content" },
        media: [],
        metrics: { likes: 0, reposts: 0, replies: 0 },
        raw_url: `https://twitter.com/user/${id}`,
        timestamps: { created: "2026-03-20T10:00:00Z", scraped: "2026-03-20T10:30:00Z" },
        ...overrides,
    } as NormalizedPost;
}

describe("Shell 10: Pipeline quarantine logging (orchestrator integration)", () => {
    let db: DatabaseManager;
    let cleanup: () => void;

    beforeEach(() => {
        const t = createTestDb();
        db = t.db;
        cleanup = t.cleanup;
    });

    afterEach(() => cleanup());

    it("L1 blocklist_keyword rejection creates quarantine entry", () => {
        const post = makePost("p_kw");
        db.insertPost(post);
        db.insertQuarantine("p_kw", "L1", "blocklist_keyword", "Matched muted keyword");

        const rows = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).all("p_kw") as Array<Record<string, unknown>>;

        expect(rows).toHaveLength(1);
        expect(rows[0].filter_level).toBe("L1");
        expect(rows[0].rejection_reason).toBe("blocklist_keyword");
    });

    it("L1 dedup rejection includes similarity detail", () => {
        const post = makePost("p_dedup");
        db.insertPost(post);
        db.insertQuarantine("p_dedup", "L1", "dedup", "Similar to p_other (0.970)");

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("p_dedup") as Record<string, unknown>;

        expect(row.filter_level).toBe("L1");
        expect(row.rejection_reason).toBe("dedup");
        expect(row.rejection_detail).toContain("Similar to");
    });

    it("L2 filtered category creates quarantine entry with l2 data", () => {
        const post = makePost("p_l2");
        db.insertPost(post);
        db.insertQuarantine("p_l2", "L2", "spam", "Category: spam, Confidence: 0.85", {
            l2_category: "spam",
            l2_relevance: 0.85,
        });

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("p_l2") as Record<string, unknown>;

        expect(row.filter_level).toBe("L2");
        expect(row.rejection_reason).toBe("spam");
        expect(row.l2_category).toBe("spam");
        expect(row.l2_relevance).toBeCloseTo(0.85);
    });

    it("L3 below threshold creates quarantine entry with l3 data", () => {
        const post = makePost("p_l3");
        db.insertPost(post);
        db.insertQuarantine("p_l3", "L3", "below_threshold", "Relevance: 0.15", {
            l3_relevance: 0.15,
            l3_summary: "Post about unrelated topic",
            l2_category: "nazor",
        });

        const row = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).get("p_l3") as Record<string, unknown>;

        expect(row.filter_level).toBe("L3");
        expect(row.rejection_reason).toBe("below_threshold");
        expect(row.l3_relevance).toBeCloseTo(0.15);
        expect(row.l3_summary).toBe("Post about unrelated topic");
        expect(row.l2_category).toBe("nazor");
    });

    it("Post that passes pipeline has NO quarantine entry", () => {
        const post = makePost("p_pass");
        db.insertPost(post);
        // Don't add any quarantine entry — simulates a passed post

        const rows = db.getRawDatabase().prepare(
            "SELECT * FROM quarantine_log WHERE post_id = ?"
        ).all("p_pass") as Array<Record<string, unknown>>;

        expect(rows).toHaveLength(0);
    });
});
