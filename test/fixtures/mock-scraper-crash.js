// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

// Mock scraper: sends 1 post, then crashes (exit 1, no done)
"use strict";

const post = JSON.stringify({
    type: "data",
    post: {
        id: "post-crash-1",
        platform: "twitter",
        author: { handle: "@crasher", displayName: "Crasher" },
        content: { text: "Before crash" },
        timestamps: { created: "2026-01-01T00:00:00Z", scraped: "2026-01-01T00:01:00Z" },
        raw_url: "https://x.com/crasher/status/1",
    },
});

process.stdout.write(post + "\n");
process.exit(1);
