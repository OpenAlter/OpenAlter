// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Web Sanitization — Tests
 *
 * 10 test cases from spec §9.
 * Mock fetch for t.co resolution.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    sanitizeText,
    sanitizeUrl,
    stripTrackingParams,
    resolveTcoUrl,
} from "../../src/sanitize/web-safety.js";

describe("stripTrackingParams", () => {
    // ── Test 1: Strip utm_* params ──
    it("strips utm_source, utm_medium, utm_campaign", () => {
        const url =
            "https://example.com/article?utm_source=twitter&utm_medium=social&utm_campaign=spring&id=42";
        const result = stripTrackingParams(url);
        expect(result).not.toContain("utm_source");
        expect(result).not.toContain("utm_medium");
        expect(result).not.toContain("utm_campaign");
        expect(result).toContain("id=42");
    });

    // ── Test 2: Strip fbclid ──
    it("strips fbclid", () => {
        const url = "https://example.com/page?fbclid=ABC123DEF456&ref=homepage";
        const result = stripTrackingParams(url);
        expect(result).not.toContain("fbclid");
        expect(result).toContain("ref=homepage");
    });

    // ── Test 8: Preserve normal URLs ──
    it("preserves normal URLs without tracking params", () => {
        const url = "https://example.com/article?page=2&sort=date";
        const result = stripTrackingParams(url);
        expect(result).toContain("page=2");
        expect(result).toContain("sort=date");
    });

    it("strips gclid and ref_src", () => {
        const url = "https://example.com/?gclid=xyz&ref_src=twsrc";
        const result = stripTrackingParams(url);
        expect(result).not.toContain("gclid");
        expect(result).not.toContain("ref_src");
    });

    it("handles invalid URLs gracefully", () => {
        const result = stripTrackingParams("not a url");
        expect(result).toBe("not a url");
    });
});

describe("sanitizeText", () => {
    // ── Test 3: Strip script tags ──
    it("strips <script> tags", () => {
        const text = "Hello <script>alert(1)</script> World";
        const result = sanitizeText(text);
        expect(result).toBe("Hello alert(1) World");
    });

    // ── Test 4: Strip bold tags ──
    it("strips <b> tags, keeps text", () => {
        const text = "<b>bold</b> text";
        const result = sanitizeText(text);
        expect(result).toBe("bold text");
    });

    // ── Test 5: Normalize multiple spaces ──
    it("collapses multiple spaces to single space", () => {
        const text = "Hello    World     Test";
        const result = sanitizeText(text);
        expect(result).toBe("Hello World Test");
    });

    // ── Test 6: Remove zero-width characters ──
    it("removes zero-width characters", () => {
        const text = "Hel\u200Blo\uFEFF Wor\u200Cld\u200D";
        const result = sanitizeText(text);
        expect(result).toBe("Hello World");
    });

    // ── Test 7: Truncate at 5000 chars ──
    it("truncates text at 5000 characters", () => {
        const text = "a".repeat(6000);
        const result = sanitizeText(text);
        expect(result.length).toBe(5000);
    });

    it("preserves newlines", () => {
        const text = "Line 1\nLine 2\nLine 3";
        const result = sanitizeText(text);
        expect(result).toBe("Line 1\nLine 2\nLine 3");
    });

    it("handles empty string", () => {
        expect(sanitizeText("")).toBe("");
    });
});

describe("sanitizeUrl", () => {
    it("strips tracking params from URLs", () => {
        const url = "https://twitter.com/article?utm_source=test";
        const result = sanitizeUrl(url);
        expect(result).not.toContain("utm_source");
    });
});

describe("resolveTcoUrl", () => {
    // ── Test 9: t.co resolution (mock fetch) ──
    it("resolves t.co URL via Location header", async () => {
        const mockFetch = vi.fn(async () => ({
            headers: new Headers({
                location: "https://example.com/real-article?utm_source=twitter",
            }),
        }));
        vi.stubGlobal("fetch", mockFetch);

        const result = await resolveTcoUrl("https://t.co/GBW54gAXOQ");

        expect(result).toBe("https://example.com/real-article");
        expect(result).not.toContain("utm_source");
        expect(mockFetch).toHaveBeenCalledWith("https://t.co/GBW54gAXOQ", {
            method: "HEAD",
            redirect: "manual",
        });

        vi.unstubAllGlobals();
    });

    // ── Test 10: Handle t.co resolve failure gracefully ──
    it("returns original URL on fetch failure", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => {
            throw new Error("Network error");
        }));

        const result = await resolveTcoUrl("https://t.co/FAILURL");
        expect(result).toBe("https://t.co/FAILURL");

        vi.unstubAllGlobals();
    });

    it("returns original URL when no Location header", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => ({
            headers: new Headers({}),
        })));

        const result = await resolveTcoUrl("https://t.co/NOLOCATION");
        expect(result).toBe("https://t.co/NOLOCATION");

        vi.unstubAllGlobals();
    });
});
