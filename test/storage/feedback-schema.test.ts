// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 0 — Schema Tests (8 tests)
 *
 * Verifies new Shell 6 tables: operator_feedback, feedback_embeddings,
 * interest_profile, source_priorities, list_members.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-schema-test-${randomUUID()}`);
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

describe("Shell 6 Schema Tests", () => {
    let db: DatabaseManager;
    let testDir: string;

    beforeEach(() => {
        const result = makeDbManager();
        db = result.db;
        testDir = result.dir;
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── Test 1: operator_feedback INSERT + UNIQUE(post_id) constraint ──

    it("#1: operator_feedback INSERT and UNIQUE(post_id) constraint", () => {
        db.insertPost(samplePost("post-1"));

        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO operator_feedback (post_id, feedback) VALUES (?, ?)"
        ).run("post-1", "positive");

        // Duplicate should fail
        expect(() =>
            raw.prepare(
                "INSERT INTO operator_feedback (post_id, feedback) VALUES (?, ?)"
            ).run("post-1", "negative")
        ).toThrow();
    });

    // ── Test 2: operator_feedback CHECK constraint on feedback value ──

    it("#2: operator_feedback CHECK constraint rejects invalid feedback value", () => {
        db.insertPost(samplePost("post-2"));

        const raw = db.getRawDatabase();
        expect(() =>
            raw.prepare(
                "INSERT INTO operator_feedback (post_id, feedback) VALUES (?, ?)"
            ).run("post-2", "neutral")
        ).toThrow();
    });

    // ── Test 3: feedback_embeddings BLOB round-trip (Float32Array) ──

    it("#3: feedback_embeddings BLOB round-trip (Float32Array)", () => {
        db.insertPost(samplePost("post-3"));

        const original = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]);
        const buffer = Buffer.from(
            original.buffer, original.byteOffset, original.byteLength
        );

        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO feedback_embeddings (post_id, feedback, vector) VALUES (?, ?, ?)"
        ).run("post-3", "positive", buffer);

        const row = raw.prepare(
            "SELECT vector FROM feedback_embeddings WHERE post_id = ?"
        ).get("post-3") as { vector: Buffer };

        const restored = new Float32Array(
            row.vector.buffer, row.vector.byteOffset,
            row.vector.byteLength / Float32Array.BYTES_PER_ELEMENT
        );

        expect(restored.length).toBe(5);
        for (let i = 0; i < 5; i++) {
            expect(restored[i]).toBeCloseTo(original[i], 5);
        }
    });

    // ── Test 4: interest_profile singleton (id=1) ──

    it("#4: interest_profile enforces singleton (id=1 default)", () => {
        const raw = db.getRawDatabase();

        // Insert default singleton
        raw.prepare(
            "INSERT INTO interest_profile (version, confidence) VALUES (1, 0.5)"
        ).run();

        const row = raw.prepare(
            "SELECT id, version, confidence FROM interest_profile"
        ).get() as { id: number; version: number; confidence: number };

        expect(row.id).toBe(1);
        expect(row.confidence).toBeCloseTo(0.5);

        // Second insert with default id=1 should conflict
        expect(() =>
            raw.prepare(
                "INSERT INTO interest_profile (version, confidence) VALUES (2, 0.9)"
            ).run()
        ).toThrow();
    });

    // ── Test 5: source_priorities UNIQUE(platform, source_type, source_id) ──

    it("#5: source_priorities UNIQUE constraint", () => {
        const raw = db.getRawDatabase();

        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, name) VALUES (?, ?, ?, ?)"
        ).run("twitter", "account", "user1", "User 1");

        // Duplicate should fail
        expect(() =>
            raw.prepare(
                "INSERT INTO source_priorities (platform, source_type, source_id, name) VALUES (?, ?, ?, ?)"
            ).run("twitter", "account", "user1", "User 1 Duplicate")
        ).toThrow();

        // Different source_id should succeed
        expect(() =>
            raw.prepare(
                "INSERT INTO source_priorities (platform, source_type, source_id, name) VALUES (?, ?, ?, ?)"
            ).run("twitter", "account", "user2", "User 2")
        ).not.toThrow();
    });

    // ── Test 6: list_members composite PK ──

    it("#6: list_members composite primary key (list_id, member_handle)", () => {
        const raw = db.getRawDatabase();

        raw.prepare(
            "INSERT INTO list_members (list_id, platform, member_handle) VALUES (?, ?, ?)"
        ).run("list-1", "twitter", "@user1");

        // Duplicate composite PK should fail
        expect(() =>
            raw.prepare(
                "INSERT INTO list_members (list_id, platform, member_handle) VALUES (?, ?, ?)"
            ).run("list-1", "twitter", "@user1")
        ).toThrow();

        // Same list, different member should succeed
        expect(() =>
            raw.prepare(
                "INSERT INTO list_members (list_id, platform, member_handle) VALUES (?, ?, ?)"
            ).run("list-1", "twitter", "@user2")
        ).not.toThrow();
    });

    // ── Test 7: Migration is idempotent (re-run) ──

    it("#7: migration is idempotent (re-run initialize())", () => {
        // initialize() was already called in beforeEach; call again
        expect(() => db.initialize()).not.toThrow();

        // Tables still exist and work
        const raw = db.getRawDatabase();
        const tables = raw.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('operator_feedback', 'feedback_embeddings', 'interest_profile', 'source_priorities', 'list_members') ORDER BY name"
        ).all() as Array<{ name: string }>;
        expect(tables.length).toBe(5);
    });

    // ── Test 8: Existing tables untouched after migration ──

    it("#8: existing Shell 2-5 tables untouched after Shell 6 migration", () => {
        // Insert data in existing tables before re-init
        db.insertPost(samplePost("survive-test"));

        const raw = db.getRawDatabase();

        // Re-initialize (Shell 6 migration runs again)
        db.initialize();

        // Existing data survived
        const post = db.getPost("survive-test");
        expect(post).not.toBeNull();
        expect(post!.id).toBe("survive-test");

        // Shell 15 bumps to 21 (adds mobile_devices, feed_version)
        // Shell 17 bumps to 22 (adds onboarding_seeds)
        const tables = raw.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).all() as Array<{ name: string }>;
        expect(tables.length).toBe(22);
    });
});
