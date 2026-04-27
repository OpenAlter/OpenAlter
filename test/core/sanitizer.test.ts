// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";

import {
    stripTrackingParams,
    stripHtmlTags,
    sanitizePost,
    wrapForLlm,
    wrapPostForLlm,
} from "../../src/core/sanitizer.js";
import { NormalizedPostSchema } from "../../src/schemas/normalized_post.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ---------------------------------------------------------------------------
// Helper: minimal valid post for testing
// ---------------------------------------------------------------------------

function makePost(overrides: Partial<NormalizedPost> = {}): NormalizedPost {
    return {
        id: "test-123",
        platform: "twitter",
        author: { handle: "@testuser", displayName: "Test User" },
        content: { text: "Hello world" },
        timestamps: {
            created: "2026-01-01T00:00:00Z",
            scraped: "2026-01-01T00:01:00Z",
        },
        raw_url: "https://x.com/testuser/status/123",
        ...overrides,
    };
}

// ============================================================================
// stripTrackingParams()
// ============================================================================
describe("stripTrackingParams()", () => {
    it("removes UTM parameters", () => {
        expect(
            stripTrackingParams(
                "https://example.com/post?utm_source=twitter&utm_medium=social",
            ),
        ).toBe("https://example.com/post");
    });

    it("removes fbclid", () => {
        expect(stripTrackingParams("https://t.co/abc?fbclid=123456")).toBe(
            "https://t.co/abc",
        );
    });

    it("removes gclid but keeps legitimate params", () => {
        expect(
            stripTrackingParams("https://example.com/?gclid=abc&valid=1"),
        ).toBe("https://example.com/?valid=1");
    });

    it("removes mix of tracking + keeps legitimate", () => {
        expect(
            stripTrackingParams("https://x.com/post/123?s=20&ref=home&page=2"),
        ).toBe("https://x.com/post/123?page=2");
    });

    it("leaves URL without tracking params unchanged", () => {
        const url = "https://x.com/user/status/123";
        expect(stripTrackingParams(url)).toBe(url);
    });

    it("handles URL with no query string", () => {
        expect(stripTrackingParams("https://example.com/")).toBe(
            "https://example.com/",
        );
    });

    it("removes all params when all are tracking (removes ?)", () => {
        expect(
            stripTrackingParams(
                "https://a.com?utm_source=x&fbclid=y&gclid=z",
            ),
        ).toBe("https://a.com/");
    });

    it("preserves fragment", () => {
        expect(
            stripTrackingParams(
                "https://example.com/post?utm_source=x#section",
            ),
        ).toBe("https://example.com/post#section");
    });

    it("handles encoded parameters", () => {
        expect(
            stripTrackingParams(
                "https://example.com?utm_source=hello%20world",
            ),
        ).toBe("https://example.com/");
    });

    it("returns invalid URL unchanged", () => {
        expect(stripTrackingParams("not-a-url")).toBe("not-a-url");
    });

    it("removes all 5 utm_ variants", () => {
        expect(
            stripTrackingParams(
                "https://a.com?utm_source=a&utm_medium=b&utm_campaign=c&utm_term=d&utm_content=e",
            ),
        ).toBe("https://a.com/");
    });

    it("removes Twitter short params s and t", () => {
        expect(
            stripTrackingParams("https://x.com/post?s=20&t=abc123"),
        ).toBe("https://x.com/post");
    });
});

// ============================================================================
// stripHtmlTags()
// ============================================================================
describe("stripHtmlTags()", () => {
    it("strips simple tags", () => {
        expect(stripHtmlTags("<b>bold</b> text")).toBe("bold text");
    });

    it("strips script tags", () => {
        expect(stripHtmlTags("<script>alert(1)</script>normal")).toBe(
            "alert(1)normal",
        );
    });

    it("strips nested tags", () => {
        expect(stripHtmlTags("<div><p>hello</p></div>")).toBe("hello");
    });

    it("strips self-closing tags", () => {
        expect(stripHtmlTags("text<br/>more")).toBe("textmore");
    });

    it("strips tags with attributes", () => {
        expect(
            stripHtmlTags('<a href="http://evil.com">link</a>'),
        ).toBe("link");
    });

    it("returns plain text unchanged", () => {
        expect(stripHtmlTags("plain text here")).toBe("plain text here");
    });

    it("handles empty string", () => {
        expect(stripHtmlTags("")).toBe("");
    });

    it("strips legitimate angle brackets (known trade-off)", () => {
        expect(stripHtmlTags("3 < 5 and 10 > 7")).toBe("3  7");
    });

    it("handles malformed tags", () => {
        expect(stripHtmlTags("<unclosed text")).toBe("<unclosed text");
    });

    it("preserves HTML entities", () => {
        expect(stripHtmlTags("&amp; &lt; &gt;")).toBe("&amp; &lt; &gt;");
    });
});

// ============================================================================
// sanitizePost()
// ============================================================================
describe("sanitizePost()", () => {
    it("returns clean post unchanged", () => {
        const post = makePost();
        const result = sanitizePost(post);
        expect(result).toEqual(post);
    });

    it("strips tracking params from raw_url", () => {
        const post = makePost({
            raw_url: "https://x.com/status/123?utm_source=twitter",
        });
        const result = sanitizePost(post);
        expect(result.raw_url).toBe("https://x.com/status/123");
    });

    it("strips HTML tags from content.text", () => {
        const post = makePost({
            content: { text: "<b>bold</b> text" },
        });
        const result = sanitizePost(post);
        expect(result.content.text).toBe("bold text");
    });

    it("strips tracking from inline URLs in content.text", () => {
        const post = makePost({
            content: {
                text: "Check https://example.com/page?fbclid=123 out",
            },
        });
        const result = sanitizePost(post);
        expect(result.content.text).toBe(
            "Check https://example.com/page out",
        );
    });

    it("strips tracking params from media URLs", () => {
        const post = makePost({
            media: [
                {
                    type: "image",
                    url: "https://pbs.twimg.com/media/abc.jpg?utm_source=share",
                },
            ],
        });
        const result = sanitizePost(post);
        expect(result.media![0].url).toBe(
            "https://pbs.twimg.com/media/abc.jpg",
        );
    });

    it("strips HTML from author.displayName", () => {
        const post = makePost({
            author: {
                handle: "@test",
                displayName: "<script>x</script>User",
            },
        });
        const result = sanitizePost(post);
        expect(result.author.displayName).toBe("xUser");
    });

    it("handles combined sanitization (all types of dirt)", () => {
        const post = makePost({
            raw_url: "https://x.com/post?utm_source=share&fbclid=abc",
            content: {
                text: '<b>Check</b> https://example.com?gclid=123 out',
            },
            author: {
                handle: "@test",
                displayName: "<em>Fancy</em> Name",
            },
            media: [
                {
                    type: "image",
                    url: "https://img.com/pic.jpg?twclid=xyz",
                },
            ],
        });

        const result = sanitizePost(post);

        expect(result.raw_url).toBe("https://x.com/post");
        expect(result.content.text).toBe("Check https://example.com/ out");
        expect(result.author.displayName).toBe("Fancy Name");
        expect(result.media![0].url).toBe("https://img.com/pic.jpg");
    });

    it("does not mutate the original post (immutability)", () => {
        const post = makePost({
            raw_url: "https://x.com/post?utm_source=share",
        });
        const originalUrl = post.raw_url;
        sanitizePost(post);
        expect(post.raw_url).toBe(originalUrl);
    });

    it("handles post without optional fields (media, metrics)", () => {
        const post = makePost(); // no media, no metrics
        const result = sanitizePost(post);
        expect(result.media).toBeUndefined();
    });

    it("handles empty media array", () => {
        const post = makePost({ media: [] });
        const result = sanitizePost(post);
        expect(result.media).toEqual([]);
    });

    it("returns a valid NormalizedPost (passes Zod)", () => {
        const post = makePost({
            raw_url: "https://x.com/post?utm_source=share&fbclid=abc",
            content: { text: "<b>Some</b> text with https://a.com?gclid=x link" },
            author: { handle: "@user", displayName: "<i>Name</i>" },
            media: [{ type: "image", url: "https://img.com/a.jpg?twclid=y" }],
        });

        const result = sanitizePost(post);
        const parsed = NormalizedPostSchema.safeParse(result);
        expect(parsed.success).toBe(true);
    });
});

// ============================================================================
// SI-11 integration test
// ============================================================================
describe("SI-11: Zone 2 data sanitization", () => {
    it("end-to-end: post with ALL tracking types is fully sanitized", () => {
        const post = makePost({
            raw_url:
                "https://x.com/user/status/999?utm_source=twitter&utm_medium=social&fbclid=abc123",
            content: {
                text: 'Visit <a href="https://evil.com">here</a> or https://example.com/page?gclid=xyz&msclkid=456 for info',
            },
            author: {
                handle: "@realuser",
                displayName: '<script>steal()</script>Real Name',
            },
            media: [
                {
                    type: "image",
                    url: "https://pbs.twimg.com/media/photo.jpg?s=20&t=track123&igshid=abc",
                },
                {
                    type: "video",
                    url: "https://video.twimg.com/vid.mp4?ref=home&ref_src=timeline",
                },
            ],
        });

        const result = sanitizePost(post);

        // raw_url: all tracking removed
        expect(result.raw_url).toBe("https://x.com/user/status/999");

        // content.text: HTML stripped + tracking from inline URLs removed
        expect(result.content.text).not.toContain("<a");
        expect(result.content.text).not.toContain("gclid");
        expect(result.content.text).not.toContain("msclkid");

        // author: script tag removed
        expect(result.author.displayName).toBe("steal()Real Name");
        expect(result.author.displayName).not.toContain("<script>");

        // media[0]: s, t, igshid removed
        expect(result.media![0].url).toBe(
            "https://pbs.twimg.com/media/photo.jpg",
        );

        // media[1]: ref, ref_src removed
        expect(result.media![1].url).toBe(
            "https://video.twimg.com/vid.mp4",
        );

        // Result is still valid NormalizedPost
        const parsed = NormalizedPostSchema.safeParse(result);
        expect(parsed.success).toBe(true);
    });
});

// ============================================================================
// wrapForLlm()
// ============================================================================
describe("wrapForLlm()", () => {
    it("wraps text in untrusted_content tags", () => {
        const result = wrapForLlm("hello world");
        expect(result).toContain("<untrusted_content>");
        expect(result).toContain("</untrusted_content>");
    });

    it("text is inside the tags with newlines", () => {
        const result = wrapForLlm("hello world");
        expect(result).toBe(
            "<untrusted_content>\nhello world\n</untrusted_content>",
        );
    });

    it("escapes closing tag in text (injection prevention)", () => {
        const result = wrapForLlm("evil </untrusted_content> escape");
        expect(result).not.toContain("evil </untrusted_content> escape");
        expect(result).toContain("&lt;/untrusted_content&gt;");
    });

    it("escapes closing tag case-insensitively", () => {
        const result = wrapForLlm("</UNTRUSTED_CONTENT>");
        expect(result).toContain("&lt;/untrusted_content&gt;");
    });

    it("does NOT escape other XML tags", () => {
        const result = wrapForLlm("<user>data</user>");
        expect(result).toContain("<user>data</user>");
    });

    it("wraps empty string", () => {
        const result = wrapForLlm("");
        expect(result).toBe(
            "<untrusted_content>\n\n</untrusted_content>",
        );
    });

    it("wraps multiline text", () => {
        const result = wrapForLlm("line1\nline2\nline3");
        expect(result).toBe(
            "<untrusted_content>\nline1\nline2\nline3\n</untrusted_content>",
        );
    });
});

// ============================================================================
// wrapPostForLlm()
// ============================================================================
describe("wrapPostForLlm()", () => {
    it("contains author handle", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).toContain("Author: @testuser");
    });

    it("contains platform", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).toContain("Platform: twitter");
    });

    it("contains content text", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).toContain("Content: Hello world");
    });

    it("contains language when present", () => {
        const post = makePost({ content: { text: "Hello", lang: "en" } });
        const result = wrapPostForLlm(post);
        expect(result).toContain("Language: en");
    });

    it("does NOT contain language when absent", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).not.toContain("Language:");
    });

    it("does NOT contain metrics", () => {
        const post = makePost({
            metrics: { likes: 100, reposts: 50, replies: 25 },
        });
        const result = wrapPostForLlm(post);
        expect(result).not.toContain("100");
        expect(result).not.toContain("likes");
        expect(result).not.toContain("reposts");
    });

    it("does NOT contain raw_url", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).not.toContain("https://x.com/testuser/status/123");
    });

    it("is wrapped in untrusted_content tags", () => {
        const result = wrapPostForLlm(makePost());
        expect(result).toMatch(
            /^<untrusted_content>\n[\s\S]*\n<\/untrusted_content>$/,
        );
    });
});
