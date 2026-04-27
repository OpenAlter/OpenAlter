// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — GraphQL endpoint registry
 *
 * Maps Twitter GraphQL operation names to handler types.
 * Used by the interceptor to route responses to the correct parser.
 */

export interface EndpointMatch {
    operation: string;
    handler: "home_timeline" | "tweet_detail" | "search" | "list" | "user_tweets" | "bookmarks";
}

const ENDPOINT_PATTERNS: EndpointMatch[] = [
    { operation: "HomeTimeline", handler: "home_timeline" },
    { operation: "HomeLatestTimeline", handler: "home_timeline" },
    { operation: "ListLatestTweetsTimeline", handler: "list" },
    { operation: "UserTweets", handler: "user_tweets" },
    { operation: "TweetDetail", handler: "tweet_detail" },
    { operation: "SearchTimeline", handler: "search" },
    { operation: "Bookmarks", handler: "bookmarks" },
];

/**
 * Match a URL against known GraphQL operation names.
 * Returns the endpoint match or null if the URL is not relevant.
 *
 * Matching is by substring — Twitter uses hash-based IDs in URLs
 * but the operation name is always present in the path.
 */
export function matchEndpoint(url: string): EndpointMatch | null {
    for (const pattern of ENDPOINT_PATTERNS) {
        if (url.includes(pattern.operation)) {
            return pattern;
        }
    }
    return null;
}
