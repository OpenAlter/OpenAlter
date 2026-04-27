// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

// Mock scraper: sends 2 posts, 1 heartbeat, done, exit 0
"use strict";

const post1 = JSON.stringify({
    type: "data",
    post: {
        id: "post-1",
        platform: "twitter",
        author: { handle: "@user1", displayName: "User One" },
        content: { text: "Hello from scraper" },
        timestamps: { created: "2026-01-01T00:00:00Z", scraped: "2026-01-01T00:01:00Z" },
        raw_url: "https://x.com/user1/status/1",
    },
});

const post2 = JSON.stringify({
    type: "data",
    post: {
        id: "post-2",
        platform: "twitter",
        author: { handle: "@user2", displayName: "User Two" },
        content: { text: "Second post" },
        timestamps: { created: "2026-01-01T00:02:00Z", scraped: "2026-01-01T00:03:00Z" },
        raw_url: "https://x.com/user2/status/2?utm_source=share&fbclid=abc123",
    },
});

const heartbeat = JSON.stringify({
    type: "heartbeat",
    ts: "2026-01-01T00:01:30Z",
});

const done = JSON.stringify({
    type: "done",
    stats: { postsScraped: 2, errorsEncountered: 0, durationMs: 1500 },
});

process.stdout.write(post1 + "\n");
process.stdout.write(heartbeat + "\n");
process.stdout.write(post2 + "\n");
process.stdout.write(done + "\n");
process.exit(0);
