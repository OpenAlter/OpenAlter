// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import {
    NormalizedPostSchema,
    PlatformEnum,
    AuthorSchema,
    ContentSchema,
    MediaSchema,
    MetricsSchema,
    TimestampsSchema,
} from "../../src/schemas/normalized_post.js";

// --- Helpers ---

/** Minimal valid post — only required fields, no optionals */
function minimalPost() {
    return {
        id: "1234567890",
        platform: "twitter" as const,
        author: { handle: "testuser" },
        content: { text: "Hello world" },
        timestamps: {
            created: "2026-02-17T10:00:00Z",
            scraped: "2026-02-17T10:01:00Z",
        },
        raw_url: "https://twitter.com/testuser/status/1234567890",
    };
}

/** Full post with all optional fields populated */
function fullPost() {
    return {
        ...minimalPost(),
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Hello world", lang: "en" },
        media: [
            { type: "image" as const, url: "https://pbs.twimg.com/media/abc.jpg" },
            { type: "video" as const, url: "https://video.twimg.com/ext/xyz.mp4" },
        ],
        metrics: { likes: 42, reposts: 7, replies: 3 },
    };
}

// ==========================================================================
// Valid data — happy paths
// ==========================================================================
describe("NormalizedPost — valid data", () => {
    it("accepts minimal valid post (only required fields)", () => {
        const result = NormalizedPostSchema.safeParse(minimalPost());
        expect(result.success).toBe(true);
    });

    it("accepts full post with all optional fields", () => {
        const result = NormalizedPostSchema.safeParse(fullPost());
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.media).toHaveLength(2);
            expect(result.data.metrics?.likes).toBe(42);
            expect(result.data.content.lang).toBe("en");
        }
    });

    it("accepts Twitter post with realistic data", () => {
        const result = NormalizedPostSchema.safeParse({
            id: "1892345678901234567",
            platform: "twitter",
            author: { handle: "elonmusk", displayName: "Elon Musk" },
            content: { text: "Just setting up my twttr", lang: "en" },
            media: [{ type: "image", url: "https://pbs.twimg.com/media/photo.jpg" }],
            metrics: { likes: 1500000, reposts: 200000, replies: 50000 },
            timestamps: {
                created: "2026-02-17T08:00:00Z",
                scraped: "2026-02-17T08:05:00Z",
            },
            raw_url: "https://x.com/elonmusk/status/1892345678901234567",
        });
        expect(result.success).toBe(true);
    });

    it("accepts RSS post with minimal structure", () => {
        const result = NormalizedPostSchema.safeParse({
            id: "https://example.com/blog/post-1",
            platform: "rss",
            author: { handle: "blog-author" },
            content: {
                text: "A long blog post about AI security...",
            },
            timestamps: {
                created: "2026-02-15T12:00:00Z",
                scraped: "2026-02-17T10:00:00Z",
            },
            raw_url: "https://example.com/blog/post-1",
        });
        expect(result.success).toBe(true);
    });

    it("accepts post with multiple media of different types", () => {
        const post = {
            ...minimalPost(),
            media: [
                { type: "image", url: "https://example.com/1.jpg" },
                { type: "gif", url: "https://example.com/2.gif" },
                { type: "link", url: "https://example.com/article" },
            ],
        };
        const result = NormalizedPostSchema.safeParse(post);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.media).toHaveLength(3);
        }
    });

    it("accepts post with zero metrics", () => {
        const post = {
            ...minimalPost(),
            metrics: { likes: 0, reposts: 0, replies: 0 },
        };
        const result = NormalizedPostSchema.safeParse(post);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.metrics?.likes).toBe(0);
        }
    });
});

// ==========================================================================
// Invalid data — rejection paths
// ==========================================================================
describe("NormalizedPost — invalid data", () => {
    it("rejects empty object", () => {
        const result = NormalizedPostSchema.safeParse({});
        expect(result.success).toBe(false);
    });

    it("rejects post without id", () => {
        const { id: _, ...noId } = minimalPost();
        const result = NormalizedPostSchema.safeParse(noId);
        expect(result.success).toBe(false);
        if (!result.success) {
            const idError = result.error.issues.find((i) => i.path.includes("id"));
            expect(idError).toBeDefined();
        }
    });

    it("rejects post with empty id", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            id: "",
        });
        expect(result.success).toBe(false);
    });

    it("rejects unknown platform", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            platform: "tiktok",
        });
        expect(result.success).toBe(false);
    });

    it("rejects post with empty text", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            content: { text: "" },
        });
        expect(result.success).toBe(false);
    });

    it("rejects invalid URL in raw_url", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            raw_url: "not-a-url",
        });
        expect(result.success).toBe(false);
    });

    it("rejects invalid URL in media", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            media: [{ type: "image", url: "bad" }],
        });
        expect(result.success).toBe(false);
    });

    it("rejects negative metrics", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            metrics: { likes: -5 },
        });
        expect(result.success).toBe(false);
    });

    it("rejects float metrics", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            metrics: { likes: 3.5 },
        });
        expect(result.success).toBe(false);
    });

    it("rejects invalid timestamp", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            timestamps: {
                created: "not-a-date",
                scraped: "2026-02-17T10:00:00Z",
            },
        });
        expect(result.success).toBe(false);
    });

    it("rejects invalid lang code (too long)", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            content: { text: "hi", lang: "english" },
        });
        expect(result.success).toBe(false);
    });

    it("rejects text exceeding max length", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            content: { text: "a".repeat(100_001) },
        });
        expect(result.success).toBe(false);
    });

    it("rejects more than 20 media items", () => {
        const media = Array.from({ length: 21 }, (_, i) => ({
            type: "image" as const,
            url: `https://example.com/${i}.jpg`,
        }));
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            media,
        });
        expect(result.success).toBe(false);
    });
});

// ==========================================================================
// Edge cases
// ==========================================================================
describe("NormalizedPost — edge cases", () => {
    it("accepts unicode text (emoji, CJK, RTL)", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            content: { text: "Hello 🌍 世界 مرحبا" },
        });
        expect(result.success).toBe(true);
    });

    it("accepts handle at max length (255)", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            author: { handle: "a".repeat(255) },
        });
        expect(result.success).toBe(true);
    });

    it("rejects handle exceeding max length (256)", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            author: { handle: "a".repeat(256) },
        });
        expect(result.success).toBe(false);
    });

    it("accepts URL with tracking parameters (sanitization is a different module)", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            raw_url: "https://twitter.com/user/status/123?utm_source=evil&fbclid=abc",
        });
        expect(result.success).toBe(true);
    });

    it("accepts empty media array", () => {
        const result = NormalizedPostSchema.safeParse({
            ...minimalPost(),
            media: [],
        });
        expect(result.success).toBe(true);
    });

    it("applies default displayName when omitted", () => {
        const result = NormalizedPostSchema.safeParse(minimalPost());
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.author.displayName).toBe("");
        }
    });
});

// ==========================================================================
// Sub-schema unit tests
// ==========================================================================
describe("PlatformEnum", () => {
    it("accepts valid platforms", () => {
        expect(PlatformEnum.safeParse("twitter").success).toBe(true);
        expect(PlatformEnum.safeParse("youtube").success).toBe(true);
        expect(PlatformEnum.safeParse("rss").success).toBe(true);
    });

    it("rejects invalid platform", () => {
        expect(PlatformEnum.safeParse("tiktok").success).toBe(false);
        expect(PlatformEnum.safeParse("").success).toBe(false);
    });
});

describe("AuthorSchema", () => {
    it("rejects empty handle", () => {
        const result = AuthorSchema.safeParse({ handle: "" });
        expect(result.success).toBe(false);
    });
});

describe("ContentSchema", () => {
    it("rejects single-char lang code", () => {
        const result = ContentSchema.safeParse({ text: "hi", lang: "e" });
        expect(result.success).toBe(false);
    });

    it("accepts exactly 2-char lang code", () => {
        const result = ContentSchema.safeParse({ text: "hi", lang: "cs" });
        expect(result.success).toBe(true);
    });
});

describe("MediaSchema", () => {
    it("rejects unknown media type", () => {
        const result = MediaSchema.safeParse({
            type: "audio",
            url: "https://example.com/file.mp3",
        });
        expect(result.success).toBe(false);
    });
});

describe("MetricsSchema", () => {
    it("accepts all fields optional (empty object)", () => {
        const result = MetricsSchema.safeParse({});
        expect(result.success).toBe(true);
    });
});

describe("TimestampsSchema", () => {
    it("rejects missing scraped timestamp", () => {
        const result = TimestampsSchema.safeParse({
            created: "2026-02-17T10:00:00Z",
        });
        expect(result.success).toBe(false);
    });
});
