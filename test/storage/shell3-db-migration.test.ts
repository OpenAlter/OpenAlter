// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 0 — DB Migration Tests
 * 16 tests covering feedback table, scheduler_state table,
 * posts column extensions, query methods, and idempotent migration.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ── Helpers ───────────────────────────────────────────────────

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell3-db-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDbManager(): { db: DatabaseManager; dir: string } {
    const dir = makeTmpDir();
    const dbPath = join(dir, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return { db, dir };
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

// ── Tests ─────────────────────────────────────────────────────

describe("Shell 3 DB Migration", () => {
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

    // ── Table existence (Tests 23-24) ─────────────────────

    it("Test #23: feedback table exists", () => {
        const raw = db.getRawDatabase();
        expect(() =>
            raw.prepare("SELECT * FROM feedback").all(),
        ).not.toThrow();
    });

    it("Test #24: scheduler_state table exists", () => {
        const raw = db.getRawDatabase();
        expect(() =>
            raw.prepare("SELECT * FROM scheduler_state").all(),
        ).not.toThrow();
    });

    // ── Feedback CRUD (Tests 25-30) ───────────────────────

    it("Test #25: feedback insert + read", () => {
        const post = samplePost({ id: "fb-post-1" });
        db.insertPost(post);
        db.insertFeedback("fb-post-1", "approve", "good post");

        const fb = db.getFeedback("fb-post-1");
        expect(fb).not.toBeNull();
        expect(fb!.action).toBe("approve");
        expect(fb!.note).toBe("good post");
        expect(fb!.created_at).toBeTruthy();
    });

    it("Test #26: feedback UNIQUE constraint", () => {
        const post = samplePost({ id: "fb-dup" });
        db.insertPost(post);
        db.insertFeedback("fb-dup", "approve");

        // Second insert should throw (UNIQUE violation)
        expect(() => db.insertFeedback("fb-dup", "reject")).toThrow();
    });

    it("Test #27: feedback update", () => {
        const post = samplePost({ id: "fb-upd" });
        db.insertPost(post);
        db.insertFeedback("fb-upd", "approve");

        db.updateFeedback("fb-upd", "reject", "changed my mind");

        const fb = db.getFeedback("fb-upd");
        expect(fb!.action).toBe("reject");
        expect(fb!.note).toBe("changed my mind");
    });

    it("Test #28: feedback FK constraint rejects nonexistent post", () => {
        expect(() =>
            db.insertFeedback("nonexistent_id", "approve"),
        ).toThrow();
    });

    it("Test #29: feedback rescue action", () => {
        const post = samplePost({ id: "fb-rescue" });
        db.insertPost(post);
        db.insertFeedback("fb-rescue", "rescue");

        const fb = db.getFeedback("fb-rescue");
        expect(fb).not.toBeNull();
        expect(fb!.action).toBe("rescue");
    });

    it("Test #30: feedback note nullable", () => {
        const post = samplePost({ id: "fb-nonote" });
        db.insertPost(post);
        db.insertFeedback("fb-nonote", "approve");

        const fb = db.getFeedback("fb-nonote");
        expect(fb).not.toBeNull();
        expect(fb!.note).toBeNull();
    });

    // ── Scheduler State (Tests 31-33) ─────────────────────

    it("Test #31: scheduler_state set + get", () => {
        db.setSchedulerState("status", "running");
        expect(db.getSchedulerState("status")).toBe("running");
    });

    it("Test #32: scheduler_state overwrite (upsert)", () => {
        db.setSchedulerState("status", "running");
        db.setSchedulerState("status", "paused");
        expect(db.getSchedulerState("status")).toBe("paused");
    });

    it("Test #33: scheduler_state nonexistent key returns null", () => {
        expect(db.getSchedulerState("unknown_key")).toBeNull();
    });

    // ── Posts column extensions (Tests 34-36) ─────────────

    it("Test #34: posts quarantine_reason column exists", () => {
        const raw = db.getRawDatabase();
        const columns = raw.pragma("table_info(posts)") as Array<{ name: string }>;
        const names = columns.map(c => c.name);
        expect(names).toContain("quarantine_reason");
    });

    it("Test #35: posts rescued_at column exists", () => {
        const raw = db.getRawDatabase();
        const columns = raw.pragma("table_info(posts)") as Array<{ name: string }>;
        const names = columns.map(c => c.name);
        expect(names).toContain("rescued_at");
    });

    it("Test #36: rescuePost sets rescued_at", () => {
        const post = samplePost({ id: "rescue-test" });
        db.insertPost(post);

        db.rescuePost("rescue-test");

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT rescued_at FROM posts WHERE id = ?")
            .get("rescue-test") as { rescued_at: string | null };
        expect(row.rescued_at).not.toBeNull();
    });

    // ── Idempotent migration (Test 37) ────────────────────

    it("Test #37: initializeDatabase twice does not error", () => {
        // db is already initialized in beforeEach
        expect(() => db.initialize()).not.toThrow();
    });

    // ── Indexes (Test 38) ──────────────────────────────────

    it("Test #38: feedback indexes exist", () => {
        const raw = db.getRawDatabase();
        const indexes = raw
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='feedback' ORDER BY name",
            )
            .all() as Array<{ name: string }>;
        const names = indexes.map(i => i.name);
        expect(names).toContain("idx_feedback_post");
        expect(names).toContain("idx_feedback_created");
    });
});
