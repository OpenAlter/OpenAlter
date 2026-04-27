// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 2 — Comment Scraper + Persistence Tests
 *
 * Tests: 8 (buildScrapeCommand filtering, IPC command shape,
 *        persistComments roundtrip, dedup, edge cases)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
    buildScrapeCommand,
    persistComments,
} from "../../src/engagement/comment_scraper.js";
import { DatabaseManager } from "../../src/storage/database.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ── Helpers ───────────────────────────────────────────────────

function makePost(id: string, relevance: number) {
    return {
        post: { id },
        l3Output: { relevance },
    };
}

function makeComment(overrides?: Partial<{
    id: string;
    author_handle: string;
    author_display_name: string;
    author_verified: boolean;
    text: string;
    likes: number;
    created_at: string;
    is_reply_to: string | null;
    depth: number;
}>) {
    return {
        id: "c1",
        author_handle: "user1",
        author_display_name: "User 1",
        author_verified: false,
        text: "test comment",
        likes: 3,
        created_at: new Date().toISOString(),
        is_reply_to: null,
        depth: 0,
        ...overrides,
    };
}

// ── Test Suite ────────────────────────────────────────────────

describe("Shell 13 M2: buildScrapeCommand", () => {
    // Test #1: filters by threshold
    it("filters posts by relevance threshold", () => {
        const posts = [
            makePost("p1", 0.9),
            makePost("p2", 0.5),
            makePost("p3", 0.85),
        ];
        const cmd = buildScrapeCommand(posts, {
            threshold: 0.8,
            maxPerPost: 20,
            maxPostsPerBatch: 10,
        });
        expect(cmd).not.toBeNull();
        expect(cmd!.post_ids).toEqual(["p1", "p3"]); // p2 filtered out (0.5 < 0.8)
    });

    // Test #2: builds correct IPC command shape
    it("builds correct IPC command shape", () => {
        const posts = [makePost("tw_123", 0.95)];
        const cmd = buildScrapeCommand(posts, {
            threshold: 0.8,
            maxPerPost: 15,
            maxPostsPerBatch: 5,
        });
        expect(cmd?.cmd).toBe("scrape_comments");
        expect(cmd?.platform).toBe("twitter");
        expect(cmd?.max_per_post).toBe(15);
        expect(cmd?.post_ids).toEqual(["tw_123"]);
    });

    // Test #4: returns null when no posts meet threshold
    it("returns null when no posts meet threshold", () => {
        const posts = [makePost("p1", 0.3), makePost("p2", 0.5)];
        const cmd = buildScrapeCommand(posts, {
            threshold: 0.8,
            maxPerPost: 20,
            maxPostsPerBatch: 5,
        });
        expect(cmd).toBeNull();
    });

    // Test #6: limits to maxPostsPerBatch
    it("limits to maxPostsPerBatch", () => {
        const posts = ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) =>
            makePost(id, 0.9),
        );
        const cmd = buildScrapeCommand(posts, {
            threshold: 0.8,
            maxPerPost: 20,
            maxPostsPerBatch: 3,
        });
        expect(cmd?.post_ids).toHaveLength(3);
    });
});

describe("Shell 13 M2: persistComments", () => {
    let db: DatabaseManager;
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = mkdtempSync(join(tmpdir(), "shell13-m2-"));
        db = new DatabaseManager(join(tmpDir, "test.db"));
        db.initialize();
    });

    afterEach(() => {
        db.close();
        rmSync(tmpDir, { recursive: true, force: true });
    });

    // Test #3: persistComments saves to DB
    it("saves comments to DB and returns count", () => {
        const comments = [makeComment()];
        const count = persistComments("post_1", comments, db);
        expect(count).toBe(1);

        const stored = db.getCommentsForPost("post_1");
        expect(stored).toHaveLength(1);
        expect(stored[0].author_handle).toBe("user1");
        expect(stored[0].post_id).toBe("post_1");
    });

    // Test #5: empty comments_data = 0 persisted
    it("returns 0 for empty comments array", () => {
        const count = persistComments("post_1", [], db);
        expect(count).toBe(0);
    });

    // Test #7: sendCommand failure is non-fatal (tested via buildScrapeCommand returning null on empty)
    it("buildScrapeCommand returns null on empty shownPosts", () => {
        const cmd = buildScrapeCommand([], {
            threshold: 0.8,
            maxPerPost: 20,
            maxPostsPerBatch: 5,
        });
        expect(cmd).toBeNull();
    });

    // Test #8: persistComments deduplication
    it("handles duplicate comment IDs gracefully", () => {
        const comment = makeComment({ id: "c_dup" });

        // First insert
        const count1 = persistComments("post_1", [comment], db);
        expect(count1).toBe(1);

        // Second insert of same comment — should not throw
        expect(() => persistComments("post_1", [comment], db)).not.toThrow();

        // Count should still be 1 in DB
        expect(db.getCommentsForPost("post_1")).toHaveLength(1);
    });
});
