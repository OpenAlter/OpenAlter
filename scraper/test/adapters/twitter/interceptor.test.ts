// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * GraphQL Interceptor — Tests
 *
 * 6 test cases from spec §8, REVIEW FIX #2.
 * Uses mock page.on('response') to verify interceptor behavior.
 */

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setupGraphQLInterceptor } from "../../../src/adapters/twitter/interceptor.js";
import type { ScraperNormalizedPost, NormalizedComment } from "../../../src/types/post.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, "../../fixtures");

const homeTimelineJson = JSON.parse(
    readFileSync(join(fixturesDir, "home-timeline.json"), "utf-8"),
);
const tweetDetailJson = JSON.parse(
    readFileSync(join(fixturesDir, "tweet-detail.json"), "utf-8"),
);

/** Create a mock page with controllable response events */
function createMockPage() {
    const handlers: Array<(response: any) => void> = [];
    return {
        on: vi.fn((event: string, handler: any) => {
            if (event === "response") handlers.push(handler);
        }),
        emitResponse: async (response: any) => {
            for (const handler of handlers) {
                await handler(response);
            }
        },
    };
}

function createMockResponse(url: string, json: unknown, status = 200) {
    return {
        url: () => url,
        status: () => status,
        headers: () => ({ "content-type": "application/json" }),
        json: vi.fn(async () => json),
    };
}

describe("setupGraphQLInterceptor", () => {
    // ── Test 1: HomeTimeline triggers onPost ──
    it("HomeTimeline response triggers parser and calls onPost", async () => {
        const mockPage = createMockPage();
        const posts: ScraperNormalizedPost[] = [];
        const onData = {
            onPost: (post: ScraperNormalizedPost) => posts.push(post),
            onComments: vi.fn(),
        };

        setupGraphQLInterceptor(mockPage as any, onData, new Set());

        const response = createMockResponse(
            "https://twitter.com/i/api/graphql/abc/HomeTimeline?variables={}",
            homeTimelineJson,
        );

        await mockPage.emitResponse(response);

        expect(posts.length).toBeGreaterThan(0);
        expect(posts[0]!.id).toBe("tw-2040960992792936525");
    });

    // ── Test 2: Non-GraphQL URL is ignored ──
    it("non-GraphQL URL is ignored", async () => {
        const mockPage = createMockPage();
        const posts: ScraperNormalizedPost[] = [];
        const onData = {
            onPost: (post: ScraperNormalizedPost) => posts.push(post),
            onComments: vi.fn(),
        };

        setupGraphQLInterceptor(mockPage as any, onData, new Set());

        const response = createMockResponse(
            "https://twitter.com/home",
            { data: {} },
        );

        await mockPage.emitResponse(response);

        expect(posts.length).toBe(0);
    });

    // ── Test 3: Duplicate post ID is deduplicated ──
    it("deduplicates posts by ID", async () => {
        const mockPage = createMockPage();
        const posts: ScraperNormalizedPost[] = [];
        const seenIds = new Set<string>();
        const onData = {
            onPost: (post: ScraperNormalizedPost) => posts.push(post),
            onComments: vi.fn(),
        };

        setupGraphQLInterceptor(mockPage as any, onData, seenIds);

        const response = createMockResponse(
            "https://twitter.com/i/api/graphql/abc/HomeTimeline?variables={}",
            homeTimelineJson,
        );

        // Emit same response twice
        await mockPage.emitResponse(response);
        const firstCount = posts.length;

        await mockPage.emitResponse(response);
        // Second emission should not add new posts (all IDs already seen)
        expect(posts.length).toBe(firstCount);
    });

    // ── Test 4: TweetDetail triggers onComments ──
    it("TweetDetail response triggers onComments", async () => {
        const mockPage = createMockPage();
        const comments: Array<{ postId: string; comments: NormalizedComment[] }> = [];
        const onData = {
            onPost: vi.fn(),
            onComments: (postId: string, c: NormalizedComment[]) =>
                comments.push({ postId, comments: c }),
        };

        setupGraphQLInterceptor(mockPage as any, onData, new Set());

        const response = createMockResponse(
            "https://twitter.com/i/api/graphql/xyz/TweetDetail?variables={}",
            tweetDetailJson,
        );

        await mockPage.emitResponse(response);

        expect(comments.length).toBeGreaterThan(0);
        expect(comments[0]!.comments.length).toBeGreaterThan(0);
    });

    // ── Test 5: JSON parse error does not crash ──
    it("JSON parse error is silently skipped", async () => {
        const mockPage = createMockPage();
        const onData = {
            onPost: vi.fn(),
            onComments: vi.fn(),
        };

        setupGraphQLInterceptor(mockPage as any, onData, new Set());

        const response = {
            url: () => "https://twitter.com/i/api/graphql/abc/HomeTimeline",
            status: () => 200,
            headers: () => ({ "content-type": "application/json" }),
            json: vi.fn(async () => { throw new Error("Network error"); }),
        };

        // Should not throw
        await mockPage.emitResponse(response);

        expect(onData.onPost).not.toHaveBeenCalled();
    });

    // ── Test 6: Non-200 response is ignored ──
    it("non-200 response is ignored", async () => {
        const mockPage = createMockPage();
        const onData = {
            onPost: vi.fn(),
            onComments: vi.fn(),
        };

        setupGraphQLInterceptor(mockPage as any, onData, new Set());

        const response = createMockResponse(
            "https://twitter.com/i/api/graphql/abc/HomeTimeline",
            homeTimelineJson,
            500,
        );

        await mockPage.emitResponse(response);

        expect(onData.onPost).not.toHaveBeenCalled();
    });
});
