// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Twitter GraphQL parser
 *
 * PURE FUNCTION — no Playwright imports, no network, no side effects.
 * Parses GraphQL JSON responses into NormalizedPost/NormalizedComment.
 *
 * Mapping sourced EXCLUSIVELY from provided graphql-dumps/ fixtures.
 * NOTHING is guessed or hallucinated.
 *
 * REVIEW FIX #4: conversation_id_str extracted for threading/dedup.
 * BUG FIX: parseTweetDetail assigns extractTweetFromResult().post to mainPost,
 *          not the ParsedTweet wrapper directly.
 */

import { ScraperNormalizedPostSchema, type ScraperNormalizedPost } from "../../types/post.js";
import { NormalizedCommentSchema, type NormalizedComment } from "../../types/post.js";

// ── Twitter date parsing ──

/**
 * Parse Twitter's date format ("Mon Apr 06 01:13:14 +0000 2026") to ISO 8601.
 */
export function parseTwitterDate(dateStr: string): string {
    return new Date(dateStr).toISOString();
}

// ── Media extraction helpers ──

interface Mp4Variant {
    bitrate?: number;
    content_type?: string;
    url?: string;
}

export function pickBestMp4Variant(variants: readonly Mp4Variant[] | undefined): string | undefined {
    if (!variants) return undefined;
    let best: Mp4Variant | undefined;
    for (const v of variants) {
        if (v.content_type !== "video/mp4" || !v.url) continue;
        if (!best || (v.bitrate ?? 0) > (best.bitrate ?? 0)) best = v;
    }
    return best?.url;
}

type ScraperMedia = NonNullable<ScraperNormalizedPost["media"]>[number];

function extractMediaEntries(legacy: any): ScraperMedia[] {
    const raw = legacy?.extended_entities?.media;
    if (!Array.isArray(raw)) return [];

    const out: ScraperMedia[] = [];
    for (const m of raw) {
        if (out.length >= 20) break;
        if (!m || typeof m !== "object") continue;

        if (m.type === "photo") {
            if (typeof m.media_url_https === "string") {
                out.push({ type: "image", url: m.media_url_https });
            }
        } else if (m.type === "animated_gif") {
            const gifUrl = pickBestMp4Variant(m.video_info?.variants);
            if (gifUrl) {
                const entry: ScraperMedia = { type: "gif", url: gifUrl };
                if (typeof m.media_url_https === "string") entry.poster_url = m.media_url_https;
                out.push(entry);
            }
            // No MP4 variant → skip this entry, keep post.
        } else if (m.type === "video") {
            const videoUrl = pickBestMp4Variant(m.video_info?.variants);
            if (videoUrl) {
                const entry: ScraperMedia = { type: "video", url: videoUrl };
                if (typeof m.media_url_https === "string") entry.poster_url = m.media_url_https;
                out.push(entry);
            }
            // HLS-only livestream snippets lack MP4 → skip entry, keep post.
        }
    }
    return out;
}

// ── Internal enriched type ──

/**
 * ParsedTweet wraps a NormalizedPost with extra metadata
 * not present in Core schema but useful for dedup and threading.
 * REVIEW FIX #4: conversation_id extracted from legacy.conversation_id_str
 */
export interface ParsedTweet {
    post: ScraperNormalizedPost;
    conversation_id: string | undefined;
    is_retweet: boolean;
    is_quote: boolean;
    quoted_status_id: string | undefined;
}

// ── Core extraction logic ──

/**
 * Extract a single tweet from a GraphQL result object.
 * Returns null if the result is malformed or fails Zod validation.
 */
export function extractTweetFromResult(result: any, scrapedAt: string): ParsedTweet | null {
    try {
        if (result?.__typename !== "Tweet") return null;

        const legacy = result.legacy;
        const user = result.core?.user_results?.result;
        if (!legacy || !user) return null;

        const screenName = user.core?.screen_name ?? "unknown";
        const media = extractMediaEntries(legacy);
        const post = {
            id: `tw-${legacy.id_str}`,
            platform: "twitter" as const,
            author: {
                handle: `@${screenName}`,
                displayName: user.core?.name ?? "",
            },
            content: {
                text: legacy.full_text ?? "",
                lang: legacy.lang && legacy.lang.length === 2 ? legacy.lang : undefined,
            },
            ...(media.length > 0 ? { media } : {}),
            metrics: {
                likes: legacy.favorite_count ?? 0,
                reposts: legacy.retweet_count ?? 0,  // Twitter "retweet_count" → Core "reposts"
                replies: legacy.reply_count ?? 0,
            },
            timestamps: {
                created: parseTwitterDate(legacy.created_at),
                scraped: scrapedAt,
            },
            raw_url: `https://twitter.com/${screenName}/status/${legacy.id_str}`,
        };

        const validated = ScraperNormalizedPostSchema.safeParse(post);
        if (!validated.success) return null;

        return {
            post: validated.data,
            // REVIEW FIX #4: Extract conversation_id for threading + dedup
            conversation_id: legacy.conversation_id_str ?? undefined,
            is_retweet: false, // Retweets have different __typename, handled separately
            is_quote: legacy.is_quote_status ?? false,
            quoted_status_id: legacy.quoted_status_id_str ?? undefined,
        };
    } catch {
        return null;
    }
}

// ── HomeTimeline parser ──

/**
 * Parse a HomeTimeline (or similar timeline) GraphQL response.
 * Returns array of ParsedTweet with enriched metadata.
 *
 * Structure: data.home.home_timeline_urt.instructions[].entries[].content.itemContent.tweet_results.result
 */
export function parseHomeTimeline(json: unknown): ParsedTweet[] {
    const scrapedAt = new Date().toISOString();
    const tweets: ParsedTweet[] = [];

    try {
        const data = json as any;
        const instructions = data?.data?.home?.home_timeline_urt?.instructions ?? [];

        for (const instruction of instructions) {
            const entries = instruction?.entries ?? [];
            for (const entry of entries) {
                const result = entry?.content?.itemContent?.tweet_results?.result;
                if (!result) continue;

                const tweet = extractTweetFromResult(result, scrapedAt);
                if (tweet) tweets.push(tweet);
            }
        }
    } catch {
        // Malformed JSON — return empty
    }

    return tweets;
}

/**
 * Convenience: extract just NormalizedPost[] for IPC emission.
 */
export function parseHomeTimelinePosts(json: unknown): ScraperNormalizedPost[] {
    return parseHomeTimeline(json).map((t) => t.post);
}

// ── TweetDetail parser (comments) ──

/**
 * Parse a TweetDetail GraphQL response.
 * Returns the main post + comment threads.
 *
 * Structure:
 * - data.threaded_conversation_with_injections_v2.instructions[].entries[]
 * - Main tweet: __typename = "TimelineTimelineItem"
 * - Comment threads: __typename = "TimelineTimelineModule"
 *
 * BUG FIX: mainPost is assigned from extracted.post (ScraperNormalizedPost),
 * not from the ParsedTweet wrapper directly.
 */
export function parseTweetDetail(json: unknown): {
    post: ScraperNormalizedPost | null;
    comments: NormalizedComment[];
} {
    const scrapedAt = new Date().toISOString();
    let mainPost: ScraperNormalizedPost | null = null;
    const comments: NormalizedComment[] = [];

    try {
        const data = json as any;
        const instructions =
            data?.data?.threaded_conversation_with_injections_v2?.instructions ?? [];

        for (const instruction of instructions) {
            const entries = instruction?.entries ?? [];
            for (const entry of entries) {
                const typename = entry?.content?.__typename;

                // Main tweet (first TimelineTimelineItem)
                if (typename === "TimelineTimelineItem" && !mainPost) {
                    const result = entry?.content?.itemContent?.tweet_results?.result;
                    if (result) {
                        // BUG FIX: extract .post from ParsedTweet, not the wrapper
                        const parsed = extractTweetFromResult(result, scrapedAt);
                        if (parsed) mainPost = parsed.post;
                    }
                }

                // Comment threads (TimelineTimelineModule)
                if (typename === "TimelineTimelineModule") {
                    const items = entry?.content?.items ?? [];
                    for (const item of items) {
                        const result = item?.item?.itemContent?.tweet_results?.result;
                        if (!result) continue;

                        const legacy = result.legacy;
                        const user = result.core?.user_results?.result;
                        if (!legacy || !user) continue;

                        const comment = {
                            id: `tw-${legacy.id_str}`,
                            author_handle: `@${user.core?.screen_name ?? "unknown"}`,
                            author_display_name: user.core?.name ?? "",
                            author_verified: user.is_blue_verified ?? false,
                            text: legacy.full_text ?? "",
                            likes: legacy.favorite_count ?? 0,
                            created_at: parseTwitterDate(legacy.created_at),
                            is_reply_to: legacy.in_reply_to_status_id_str ?? null,
                            depth: legacy.in_reply_to_status_id_str
                                ? mainPost &&
                                  legacy.in_reply_to_status_id_str ===
                                      mainPost.id.replace("tw-", "")
                                    ? 0
                                    : 1
                                : 0,
                        };

                        const validated = NormalizedCommentSchema.safeParse(comment);
                        if (validated.success) comments.push(validated.data);
                    }
                }
            }
        }
    } catch {
        // Malformed JSON
    }

    return { post: mainPost, comments };
}
