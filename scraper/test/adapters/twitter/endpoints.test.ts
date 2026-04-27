// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Endpoint registry — Tests
 *
 * 5 test cases from spec §8.
 */

import { describe, it, expect } from "vitest";
import { matchEndpoint } from "../../../src/adapters/twitter/endpoints.js";

describe("matchEndpoint", () => {
    // ── Test 1: HomeTimeline matches ──
    it("URL with HomeTimeline matches as home_timeline", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("home_timeline");
        expect(result!.operation).toBe("HomeTimeline");
    });

    // ── Test 2: TweetDetail matches ──
    it("URL with TweetDetail matches as tweet_detail", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/xyz789/TweetDetail?variables=%7B%7D",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("tweet_detail");
    });

    // ── Test 3: SearchTimeline matches ──
    it("URL with SearchTimeline matches as search", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/def456/SearchTimeline?variables=%7B%7D",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("search");
    });

    // ── Test 4: Unrelated URL ──
    it("unrelated URL returns null", () => {
        expect(matchEndpoint("https://twitter.com/home")).toBeNull();
        expect(matchEndpoint("https://api.twitter.com/1.1/statuses")).toBeNull();
        expect(matchEndpoint("https://google.com/search")).toBeNull();
    });

    // ── Test 5: URL with hash IDs still matches ──
    it("URL with hash IDs still matches by operation name", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/aB3cD4eF5gH6iJ7/HomeTimeline?variables=%7B%22count%22%3A20%7D&features=%7B%7D",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("home_timeline");
    });

    it("HomeLatestTimeline matches as home_timeline", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/xxx/HomeLatestTimeline",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("home_timeline");
    });

    it("Bookmarks matches as bookmarks", () => {
        const result = matchEndpoint(
            "https://twitter.com/i/api/graphql/xxx/Bookmarks",
        );
        expect(result).not.toBeNull();
        expect(result!.handler).toBe("bookmarks");
    });
});
