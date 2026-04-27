// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

// Mock scraper: reads credentials from stdin, sends them back as post content
"use strict";

let input = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => {
    input += chunk;
});
process.stdin.on("end", () => {
    const creds = input.trim();

    const post = JSON.stringify({
        type: "data",
        post: {
            id: "cred-echo",
            platform: "twitter",
            author: { handle: "@credtest", displayName: "Cred Test" },
            content: { text: "received:" + creds },
            timestamps: { created: "2026-01-01T00:00:00Z", scraped: "2026-01-01T00:01:00Z" },
            raw_url: "https://x.com/credtest/1",
        },
    });

    const done = JSON.stringify({
        type: "done",
        stats: { postsScraped: 1, errorsEncountered: 0, durationMs: 100 },
    });

    process.stdout.write(post + "\n");
    process.stdout.write(done + "\n");
    process.exit(0);
});
