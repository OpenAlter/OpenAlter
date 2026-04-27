// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — GraphQL interceptor
 *
 * REVIEW FIX #2: Glue code between Playwright page.on('response') and the parser.
 *
 * Flow:
 * 1. page.on('response') fires
 * 2. Check URL against endpoint registry (matchEndpoint)
 * 3. If relevant: read JSON body
 * 4. Call appropriate parser (pure function)
 * 5. Sanitize each post (web-safety)
 * 6. Call onData callback (which sends to IPC)
 *
 * Dedup via seenIds Set across scroll cycles.
 */

import type { Page, Response } from "playwright";
import { matchEndpoint } from "./endpoints.js";
import { parseHomeTimelinePosts, parseTweetDetail } from "./parser.js";
import { sanitizeText, sanitizeUrl } from "../../sanitize/web-safety.js";
import type { DataCallback } from "../interface.js";
import type { ScraperNormalizedPost } from "../../types/post.js";

/** Apply web-safety sanitization to post text and URLs */
function sanitizePost(post: ScraperNormalizedPost): ScraperNormalizedPost {
    return {
        ...post,
        content: {
            ...post.content,
            text: sanitizeText(post.content.text),
        },
        raw_url: sanitizeUrl(post.raw_url),
    };
}

/**
 * Wire GraphQL interception on a page.
 *
 * IMPORTANT: Interception callback ONLY captures JSON and calls parser.
 * NO parsing logic inside the callback itself.
 */
export function setupGraphQLInterceptor(
    page: Page,
    onData: DataCallback,
    seenIds: Set<string>,
): void {
    page.on("response", async (response: Response) => {
        try {
            const url = response.url();
            const endpoint = matchEndpoint(url);
            if (!endpoint) return;

            // Only process successful JSON responses
            if (response.status() !== 200) return;
            const contentType = response.headers()["content-type"] ?? "";
            if (!contentType.includes("application/json")) return;

            const json = await response.json();

            switch (endpoint.handler) {
                case "home_timeline":
                case "list":
                case "search":
                case "user_tweets":
                case "bookmarks": {
                    // All timeline-like responses use same structure
                    const posts = parseHomeTimelinePosts(json);
                    for (const post of posts) {
                        if (seenIds.has(post.id)) continue; // dedup
                        seenIds.add(post.id);
                        const sanitized = sanitizePost(post);
                        onData.onPost(sanitized);
                    }
                    break;
                }
                case "tweet_detail": {
                    const { post, comments } = parseTweetDetail(json);
                    if (post && !seenIds.has(post.id)) {
                        seenIds.add(post.id);
                        onData.onPost(sanitizePost(post));
                    }
                    if (comments.length > 0 && post) {
                        onData.onComments(post.id, comments);
                    }
                    break;
                }
            }
        } catch {
            // Response body read can fail (e.g. network error mid-stream)
            // Silently skip — next scroll will load more data
        }
    });
}
