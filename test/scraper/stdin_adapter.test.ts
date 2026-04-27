// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — StdinAdapter Tests
 * 6 tests covering JSON array, NDJSON, empty input, invalid JSON,
 * consumed flag, and mixed valid/invalid entries.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { StdinAdapter } from "../../src/scraper/stdin_adapter.js";

// ── Helpers ───────────────────────────────────────────────────

function fixturesDir(): string {
    return path.join(__dirname, "..", "fixtures", "scraper");
}

/** Read valid_posts.ndjson and return as JSON array string. */
function validPostsAsJsonArray(): string {
    const content = fs.readFileSync(path.join(fixturesDir(), "valid_posts.ndjson"), "utf-8");
    const objects = content.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
    return JSON.stringify(objects);
}

/** Read valid_posts.ndjson as raw NDJSON string (2 posts). */
function validPostsAsNdjson(count = 2): string {
    const content = fs.readFileSync(path.join(fixturesDir(), "valid_posts.ndjson"), "utf-8");
    return content.split("\n").filter((l) => l.trim()).slice(0, count).join("\n");
}

// ── Tests ─────────────────────────────────────────────────────

describe("StdinAdapter", () => {
    // ── Test 16: Read JSON array ──────────────────────────

    it("Test #16: reads JSON array — 5 NormalizedPost", async () => {
        const input = validPostsAsJsonArray();
        const adapter = new StdinAdapter(() => Promise.resolve(input));

        const result = await adapter.scrape();

        expect(result.posts).toHaveLength(5);
        expect(result.metadata.source).toBe("stdin");
        expect(result.metadata.validCount).toBe(5);
        expect(result.metadata.invalidCount).toBe(0);
    });

    // ── Test 17: Read NDJSON ──────────────────────────────

    it("Test #17: reads NDJSON lines — 2 NormalizedPost", async () => {
        const input = validPostsAsNdjson(2);
        const adapter = new StdinAdapter(() => Promise.resolve(input));

        const result = await adapter.scrape();

        expect(result.posts).toHaveLength(2);
        expect(result.metadata.rawCount).toBe(2);
    });

    // ── Test 18: Empty stdin ──────────────────────────────

    it("Test #18: empty stdin → posts=[], rawCount=0", async () => {
        const adapter = new StdinAdapter(() => Promise.resolve(""));

        const result = await adapter.scrape();

        expect(result.posts).toHaveLength(0);
        expect(result.metadata.rawCount).toBe(0);
    });

    // ── Test 19: Invalid JSON ─────────────────────────────

    it("Test #19: invalid JSON → throws", async () => {
        const adapter = new StdinAdapter(() => Promise.resolve("this is not json"));

        await expect(adapter.scrape()).rejects.toThrow();
    });

    // ── Test 20: Consumed flag ────────────────────────────

    it("Test #20: second scrape() → empty (consumed flag)", async () => {
        const input = validPostsAsNdjson(2);
        const adapter = new StdinAdapter(() => Promise.resolve(input));

        const r1 = await adapter.scrape();
        expect(r1.posts).toHaveLength(2);

        const r2 = await adapter.scrape();
        expect(r2.posts).toHaveLength(0);
        expect(r2.metadata.rawCount).toBe(0);
    });

    // ── Test 21: Mixed valid/invalid ──────────────────────

    it("Test #21: JSON array with 2 valid + 1 invalid → 2 posts, invalidCount=1", async () => {
        const valid1 = {
            id: "stdin-mix-1",
            platform: "twitter",
            author: { handle: "user1", displayName: "User One" },
            content: { text: "Valid post one.", lang: "en" },
            timestamps: { created: "2026-02-28T10:00:00.000Z", scraped: "2026-02-28T10:05:00.000Z" },
            raw_url: "https://x.com/user1/1",
        };
        const valid2 = {
            id: "stdin-mix-2",
            platform: "twitter",
            author: { handle: "user2", displayName: "User Two" },
            content: { text: "Valid post two.", lang: "en" },
            timestamps: { created: "2026-02-28T09:00:00.000Z", scraped: "2026-02-28T09:05:00.000Z" },
            raw_url: "https://x.com/user2/2",
        };
        const invalid = { missing: "required fields" };

        const input = JSON.stringify([valid1, invalid, valid2]);
        const adapter = new StdinAdapter(() => Promise.resolve(input));

        const result = await adapter.scrape();

        expect(result.posts).toHaveLength(2);
        expect(result.metadata.invalidCount).toBe(1);
        expect(result.metadata.validCount).toBe(2);
        expect(result.metadata.rawCount).toBe(3);
    });
});
