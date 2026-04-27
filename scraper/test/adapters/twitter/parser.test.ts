// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Twitter GraphQL parser — Tests against real fixture data
 *
 * 21 test cases from spec §8.
 * CRITICAL: Tests against real GraphQL dump data from graphql-dumps/.
 * Fixtures are trimmed (~20KB) per REVIEW FIX #8.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
    parseHomeTimeline,
    parseHomeTimelinePosts,
    parseTweetDetail,
    parseTwitterDate,
} from "../../../src/adapters/twitter/parser.js";
import { ScraperNormalizedPostSchema, NormalizedCommentSchema } from "../../../src/types/post.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, "../../fixtures");

// Load trimmed fixtures
const homeTimelineJson = JSON.parse(
    readFileSync(join(fixturesDir, "home-timeline.json"), "utf-8"),
);
const tweetDetailJson = JSON.parse(
    readFileSync(join(fixturesDir, "tweet-detail.json"), "utf-8"),
);

describe("parseTwitterDate", () => {
    it("converts Twitter date format to ISO 8601", () => {
        const result = parseTwitterDate("Mon Apr 06 01:13:14 +0000 2026");
        expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
        expect(result).toContain("2026-04-06");
    });
});

describe("parseHomeTimeline", () => {
    // ── Test 1: Returns tweets ──
    it("returns tweets from fixture data", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets.length).toBeGreaterThan(0);
    });

    // ── Test 2: First post has correct ID ──
    it("first post has id tw-2040960992792936525", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.id).toBe("tw-2040960992792936525");
    });

    // ── Test 3: Author handle ──
    it("first post author handle is @elonmusk", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.author.handle).toBe("@elonmusk");
    });

    // ── Test 4: Author displayName ──
    it("first post author displayName is Elon Musk", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.author.displayName).toBe("Elon Musk");
    });

    // ── Test 5: Content text ──
    it("first post content text is 'True'", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.content.text).toBe("True");
    });

    // ── Test 6: Likes ──
    it("first post likes = 35824", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.metrics!.likes).toBe(35824);
    });

    // ── Test 7: Reposts (retweet_count → reposts) ──
    it("first post reposts = 3111 (from retweet_count)", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.metrics!.reposts).toBe(3111);
    });

    // ── Test 8: Replies ──
    it("first post replies = 1829", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.metrics!.replies).toBe(1829);
    });

    // ── Test 9: Language ──
    it("first post lang = 'en'", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        expect(tweets[0]!.post.content.lang).toBe("en");
    });

    // ── Test 10: Timestamps.created is valid ISO 8601 ──
    it("first post timestamps.created is valid ISO 8601", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        const created = tweets[0]!.post.timestamps.created;
        expect(created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
        // Verify it's parseable
        expect(new Date(created).getFullYear()).toBe(2026);
    });

    // ── Test 11: raw_url contains screen_name and id_str ──
    it("raw_url contains screen_name and id_str", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        const url = tweets[0]!.post.raw_url;
        expect(url).toContain("elonmusk");
        expect(url).toContain("2040960992792936525");
    });

    // ── Test 12: All posts pass schema validation ──
    it("all posts pass ScraperNormalizedPostSchema validation", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        for (const tweet of tweets) {
            const result = ScraperNormalizedPostSchema.safeParse(tweet.post);
            expect(result.success).toBe(true);
        }
    });

    // ── Test 13: conversation_id extracted (REVIEW FIX #4) ──
    it("conversation_id extracted from legacy.conversation_id_str", () => {
        const tweets = parseHomeTimeline(homeTimelineJson);
        // At least the first tweet should have a conversation_id
        const first = tweets[0]!;
        expect(first.conversation_id).toBeDefined();
        expect(typeof first.conversation_id).toBe("string");
    });

    // ── Test 14: Graceful on null ──
    it("parseHomeTimeline(null) returns empty array", () => {
        const result = parseHomeTimeline(null);
        expect(result).toEqual([]);
    });

    // ── Test 15: Graceful on empty ──
    it("parseHomeTimeline({}) returns empty array", () => {
        const result = parseHomeTimeline({});
        expect(result).toEqual([]);
    });
});

describe("parseHomeTimelinePosts", () => {
    it("returns ScraperNormalizedPost[] without ParsedTweet wrapper", () => {
        const posts = parseHomeTimelinePosts(homeTimelineJson);
        expect(posts.length).toBeGreaterThan(0);
        // Should be plain posts, not ParsedTweet objects
        expect(posts[0]!).not.toHaveProperty("conversation_id");
        expect(posts[0]!).toHaveProperty("id");
        expect(posts[0]!).toHaveProperty("platform");
    });
});

describe("parseTweetDetail", () => {
    // ── Test 16: Returns main post ──
    it("returns main post", () => {
        const { post } = parseTweetDetail(tweetDetailJson);
        expect(post).not.toBeNull();
    });

    // ── Test 17: Returns comments ──
    it("returns comments", () => {
        const { comments } = parseTweetDetail(tweetDetailJson);
        expect(comments.length).toBeGreaterThan(0);
    });

    // ── Test 18: Comment has in_reply_to field ──
    it("comment has in_reply_to field", () => {
        const { comments } = parseTweetDetail(tweetDetailJson);
        const firstComment = comments[0]!;
        expect(firstComment.is_reply_to).toBeDefined();
    });

    // ── Test 19: Comment author handle ──
    it("first comment author handle is @rolypolyistaken", () => {
        const { comments } = parseTweetDetail(tweetDetailJson);
        const firstComment = comments[0]!;
        expect(firstComment.author_handle).toBe("@rolypolyistaken");
    });

    // ── Test 20: Comment text matches dump ──
    it("first comment text matches dump", () => {
        const { comments } = parseTweetDetail(tweetDetailJson);
        const firstComment = comments[0]!;
        expect(firstComment.text).toContain(
            "@xenocosmography There are times when you shouldn",
        );
    });

    // ── Test 21: All comments pass schema validation ──
    it("all comments pass NormalizedCommentSchema validation", () => {
        const { comments } = parseTweetDetail(tweetDetailJson);
        for (const comment of comments) {
            const result = NormalizedCommentSchema.safeParse(comment);
            expect(result.success).toBe(true);
        }
    });

    it("main post passes ScraperNormalizedPostSchema validation", () => {
        const { post } = parseTweetDetail(tweetDetailJson);
        expect(post).not.toBeNull();
        const result = ScraperNormalizedPostSchema.safeParse(post);
        expect(result.success).toBe(true);
    });

    it("parseTweetDetail(null) returns null post and empty comments", () => {
        const result = parseTweetDetail(null);
        expect(result.post).toBeNull();
        expect(result.comments).toEqual([]);
    });
});
