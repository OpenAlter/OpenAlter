// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

// Mock scraper: sends invalid JSON, invalid schema, oversized line, valid posts, done
"use strict";

const validPost1 = JSON.stringify({
    type: "data",
    post: {
        id: "valid-1",
        platform: "twitter",
        author: { handle: "@valid", displayName: "Valid" },
        content: { text: "Valid post before invalid" },
        timestamps: { created: "2026-01-01T00:00:00Z", scraped: "2026-01-01T00:01:00Z" },
        raw_url: "https://x.com/valid/1",
    },
});

const invalidJson = "{{{broken json";

const invalidSchema = JSON.stringify({ type: "unknown_type", data: 123 });

// Oversized line (to be tested with small maxLineSizeBytes)
const oversized = JSON.stringify({
    type: "data",
    post: {
        id: "oversized-1",
        platform: "twitter",
        author: { handle: "@big", displayName: "Big" },
        content: { text: "x".repeat(2000) },
        timestamps: { created: "2026-01-01T00:00:00Z", scraped: "2026-01-01T00:01:00Z" },
        raw_url: "https://x.com/big/1",
    },
});

const validPost2 = JSON.stringify({
    type: "data",
    post: {
        id: "valid-2",
        platform: "twitter",
        author: { handle: "@valid2", displayName: "Valid 2" },
        content: { text: "Valid post after invalid" },
        timestamps: { created: "2026-01-01T00:02:00Z", scraped: "2026-01-01T00:03:00Z" },
        raw_url: "https://x.com/valid2/2",
    },
});

const errorMsg = JSON.stringify({
    type: "error",
    code: "SCRAPE_FAIL",
    message: "Failed to load page",
});

const done = JSON.stringify({
    type: "done",
    stats: { postsScraped: 2, errorsEncountered: 1, durationMs: 2000 },
});

process.stdout.write(validPost1 + "\n");
process.stdout.write(invalidJson + "\n");
process.stdout.write(invalidSchema + "\n");
process.stdout.write(oversized + "\n");
process.stdout.write(validPost2 + "\n");
process.stdout.write(errorMsg + "\n");
process.stdout.write(done + "\n");
process.exit(0);
