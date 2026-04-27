// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 — feedback_sink helper tests
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import { actionToRagLabel, recordOperatorFeedback } from "../../src/rag/feedback_sink.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-feedback-sink-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDb(): { db: DatabaseManager; dir: string } {
    const dir = makeTmpDir();
    const db = new DatabaseManager(join(dir, "test.db"));
    db.initialize();
    return { db, dir };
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

function countFeedbackEmbeddings(db: DatabaseManager, postId: string): number {
    const row = db.getRawDatabase().prepare(
        "SELECT COUNT(*) AS c FROM feedback_embeddings WHERE post_id = ?"
    ).get(postId) as { c: number };
    return row.c;
}

function getFeedbackEmbeddingLabel(db: DatabaseManager, postId: string): string | null {
    const row = db.getRawDatabase().prepare(
        "SELECT feedback FROM feedback_embeddings WHERE post_id = ?"
    ).get(postId) as { feedback: string } | undefined;
    return row?.feedback ?? null;
}

describe("actionToRagLabel", () => {
    it("maps 'approve' to 'positive'", () => {
        expect(actionToRagLabel("approve")).toBe("positive");
    });

    it("maps 'reject' to 'negative'", () => {
        expect(actionToRagLabel("reject")).toBe("negative");
    });

    it("returns null for unknown actions", () => {
        expect(actionToRagLabel("defer")).toBeNull();
        expect(actionToRagLabel("skip")).toBeNull();
        expect(actionToRagLabel("")).toBeNull();
        expect(actionToRagLabel("APPROVE")).toBeNull();
    });
});

describe("recordOperatorFeedback", () => {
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

    it("writes an operator_feedback row", () => {
        db.insertPost(samplePost("post-1"));
        db.insertEmbedding("post-1", new Float32Array([1, 0, 0]), "nomic-embed-text");

        recordOperatorFeedback(db, "post-1", "positive");

        const stored = db.getOperatorFeedbackForPost("post-1");
        expect(stored).not.toBeNull();
        expect(stored?.feedback).toBe("positive");
    });

    it("returns embedding_copied=true when embedding exists", () => {
        db.insertPost(samplePost("post-1"));
        db.insertEmbedding("post-1", new Float32Array([1, 0, 0]), "nomic-embed-text");

        const result = recordOperatorFeedback(db, "post-1", "positive");

        expect(result.embedding_copied).toBe(true);
        expect(countFeedbackEmbeddings(db, "post-1")).toBe(1);
    });

    it("returns embedding_copied=false when embedding missing; operator_feedback still written", () => {
        db.insertPost(samplePost("post-1"));
        // no insertEmbedding

        const result = recordOperatorFeedback(db, "post-1", "positive");

        expect(result.embedding_copied).toBe(false);
        expect(countFeedbackEmbeddings(db, "post-1")).toBe(0);
        expect(db.getOperatorFeedbackForPost("post-1")?.feedback).toBe("positive");
    });

    it("toggling positive -> negative leaves exactly one feedback_embeddings row with the new label", () => {
        db.insertPost(samplePost("post-1"));
        db.insertEmbedding("post-1", new Float32Array([1, 0, 0]), "nomic-embed-text");

        recordOperatorFeedback(db, "post-1", "positive");
        expect(countFeedbackEmbeddings(db, "post-1")).toBe(1);
        expect(getFeedbackEmbeddingLabel(db, "post-1")).toBe("positive");

        recordOperatorFeedback(db, "post-1", "negative");
        expect(countFeedbackEmbeddings(db, "post-1")).toBe(1);
        expect(getFeedbackEmbeddingLabel(db, "post-1")).toBe("negative");
        expect(db.getOperatorFeedbackForPost("post-1")?.feedback).toBe("negative");
    });
});
