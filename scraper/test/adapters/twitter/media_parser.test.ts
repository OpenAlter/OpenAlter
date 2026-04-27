// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Media extraction tests for the Twitter parser.
 *
 * Covers the three media shapes from legacy.extended_entities.media: photo,
 * animated_gif, and video. Fixtures are hand-crafted minimal shapes so the
 * tests don't depend on the trimmed home-timeline / tweet-detail fixtures
 * (which drop extended_entities for size).
 */

import { describe, it, expect } from "vitest";
import { extractTweetFromResult, pickBestMp4Variant } from "../../../src/adapters/twitter/parser.js";

const BASE_USER = {
    core: { screen_name: "alice", name: "Alice" },
};

function makeResult(extendedMedia: unknown[]): unknown {
    return {
        __typename: "Tweet",
        core: { user_results: { result: BASE_USER } },
        legacy: {
            id_str: "100",
            full_text: "hello",
            favorite_count: 0,
            retweet_count: 0,
            reply_count: 0,
            created_at: "Mon Apr 06 01:13:14 +0000 2026",
            extended_entities: { media: extendedMedia },
        },
    };
}

describe("pickBestMp4Variant", () => {
    it("returns highest-bitrate mp4 and skips HLS", () => {
        const url = pickBestMp4Variant([
            { content_type: "application/x-mpegURL", url: "https://example.com/stream.m3u8" },
            { bitrate: 256000, content_type: "video/mp4", url: "https://example.com/low.mp4" },
            { bitrate: 2176000, content_type: "video/mp4", url: "https://example.com/hd.mp4" },
            { bitrate: 832000, content_type: "video/mp4", url: "https://example.com/mid.mp4" },
        ]);
        expect(url).toBe("https://example.com/hd.mp4");
    });

    it("returns undefined when no mp4 variants present (HLS-only livestream)", () => {
        expect(pickBestMp4Variant([
            { content_type: "application/x-mpegURL", url: "https://example.com/only.m3u8" },
        ])).toBeUndefined();
        expect(pickBestMp4Variant([])).toBeUndefined();
        expect(pickBestMp4Variant(undefined)).toBeUndefined();
    });
});

describe("extractTweetFromResult — media extraction", () => {
    it("maps photo to image with media_url_https", () => {
        const tweet = extractTweetFromResult(
            makeResult([{ type: "photo", media_url_https: "https://pbs.twimg.com/media/abc.jpg" }]),
            new Date().toISOString(),
        );
        expect(tweet?.post.media).toEqual([
            { type: "image", url: "https://pbs.twimg.com/media/abc.jpg" },
        ]);
    });

    it("maps animated_gif to gif with poster and mp4 url", () => {
        const tweet = extractTweetFromResult(
            makeResult([{
                type: "animated_gif",
                media_url_https: "https://pbs.twimg.com/tweet_video_thumb/gif.jpg",
                video_info: { variants: [
                    { bitrate: 0, content_type: "video/mp4", url: "https://video.twimg.com/tweet_video/gif.mp4" },
                ] },
            }]),
            new Date().toISOString(),
        );
        expect(tweet?.post.media).toEqual([{
            type: "gif",
            url: "https://video.twimg.com/tweet_video/gif.mp4",
            poster_url: "https://pbs.twimg.com/tweet_video_thumb/gif.jpg",
        }]);
    });

    it("maps video to highest-bitrate mp4 with poster_url from media_url_https", () => {
        const tweet = extractTweetFromResult(
            makeResult([{
                type: "video",
                media_url_https: "https://pbs.twimg.com/amplify_video_thumb/poster.jpg",
                video_info: { variants: [
                    { content_type: "application/x-mpegURL", url: "https://video.twimg.com/stream.m3u8" },
                    { bitrate: 256000, content_type: "video/mp4", url: "https://video.twimg.com/480.mp4" },
                    { bitrate: 2176000, content_type: "video/mp4", url: "https://video.twimg.com/720.mp4" },
                ] },
            }]),
            new Date().toISOString(),
        );
        expect(tweet?.post.media).toEqual([{
            type: "video",
            url: "https://video.twimg.com/720.mp4",
            poster_url: "https://pbs.twimg.com/amplify_video_thumb/poster.jpg",
        }]);
    });

    it("skips video entries without mp4 variants but keeps the rest of the post", () => {
        const tweet = extractTweetFromResult(
            makeResult([
                { type: "video", media_url_https: "https://pbs.twimg.com/poster.jpg", video_info: { variants: [
                    { content_type: "application/x-mpegURL", url: "https://video.twimg.com/only.m3u8" },
                ] } },
                { type: "photo", media_url_https: "https://pbs.twimg.com/media/abc.jpg" },
            ]),
            new Date().toISOString(),
        );
        expect(tweet).not.toBeNull();
        expect(tweet?.post.media).toEqual([
            { type: "image", url: "https://pbs.twimg.com/media/abc.jpg" },
        ]);
    });

    it("omits media entirely when no entries map cleanly", () => {
        const tweet = extractTweetFromResult(
            makeResult([]),
            new Date().toISOString(),
        );
        expect(tweet?.post.media).toBeUndefined();
    });

    it("clamps to 20 entries even if the source lists more", () => {
        const entries = Array.from({ length: 25 }, () => ({
            type: "photo" as const,
            media_url_https: "https://pbs.twimg.com/media/abc.jpg",
        }));
        const tweet = extractTweetFromResult(
            makeResult(entries),
            new Date().toISOString(),
        );
        expect(tweet?.post.media?.length).toBe(20);
    });
});
