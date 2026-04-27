// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * TwitterAdapter — Tests
 *
 * 8 test cases from spec §8, REVIEW FIX #3.
 * Tests navigation, auth detection, rate limiting, cookie filtering.
 */

import { describe, it, expect, vi } from "vitest";
import { TwitterAdapter } from "../../../src/adapters/twitter/adapter.js";

describe("TwitterAdapter", () => {
    const adapter = new TwitterAdapter();

    // ── Test 1: navigateToTarget home_feed ──
    it("navigateToTarget home_feed navigates to /home", async () => {
        const mockPage = {
            goto: vi.fn(async () => {}),
        };

        await adapter.navigateToTarget(mockPage as any, { type: "home_feed" });

        expect(mockPage.goto).toHaveBeenCalledWith(
            "https://twitter.com/home",
            expect.objectContaining({ waitUntil: "domcontentloaded" }),
        );
    });

    // ── Test 2: navigateToTarget list ──
    it("navigateToTarget list navigates to /i/lists/{id}", async () => {
        const mockPage = {
            goto: vi.fn(async () => {}),
        };

        await adapter.navigateToTarget(mockPage as any, {
            type: "list",
            list_id: "123456",
        });

        expect(mockPage.goto).toHaveBeenCalledWith(
            "https://twitter.com/i/lists/123456",
            expect.objectContaining({ waitUntil: "domcontentloaded" }),
        );
    });

    // ── Test 3: navigateToTarget search encodes query ──
    it("navigateToTarget search URL-encodes the query", async () => {
        const mockPage = {
            goto: vi.fn(async () => {}),
        };

        await adapter.navigateToTarget(mockPage as any, {
            type: "search",
            query: "AI safety",
        });

        const calledUrl = mockPage.goto.mock.calls[0]![0];
        expect(calledUrl).toContain("AI%20safety");
        expect(calledUrl).toContain("src=typed_query");
    });

    // ── Test 4: detectAuthExpired on /login URL ──
    it("detectAuthExpired returns true when URL contains /login", async () => {
        const mockPage = {
            url: () => "https://twitter.com/i/flow/login",
        };

        const result = await adapter.detectAuthExpired(mockPage as any);
        expect(result).toBe(true);
    });

    // ── Test 5: detectAuthExpired on 401 ──
    it("detectAuthExpired returns true on HTTP 401", async () => {
        const mockPage = {
            url: () => "https://twitter.com/home",
        };
        const mockResponse = {
            status: () => 401,
        };

        const result = await adapter.detectAuthExpired(
            mockPage as any,
            mockResponse as any,
        );
        expect(result).toBe(true);
    });

    // ── Test 6: detectAuthExpired on error code 32 ──
    it("detectAuthExpired returns true on GraphQL error code 32", async () => {
        const mockPage = {
            url: () => "https://twitter.com/home",
        };
        const mockResponse = {
            status: () => 200,
            json: async () => ({
                errors: [{ code: 32, message: "Could not authenticate you" }],
            }),
        };

        const result = await adapter.detectAuthExpired(
            mockPage as any,
            mockResponse as any,
        );
        expect(result).toBe(true);
    });

    // ── Test 7: detectRateLimit on 429 ──
    it("detectRateLimit returns true on HTTP 429", () => {
        const mockResponse = {
            status: () => 429,
        };

        expect(adapter.detectRateLimit(mockResponse as any)).toBe(true);
    });

    // ── Test 8: filterCookies ──
    it("filterCookies keeps .twitter.com, rejects .arkoselabs.com", () => {
        const cookies = [
            { name: "ct0", value: "abc", domain: ".twitter.com", path: "/" },
            { name: "auth", value: "xyz", domain: ".x.com", path: "/" },
            { name: "arkose", value: "def", domain: ".arkoselabs.com", path: "/" },
            { name: "track", value: "ghi", domain: ".google.com", path: "/" },
        ];

        const filtered = adapter.filterCookies(cookies);

        expect(filtered).toHaveLength(2);
        expect(filtered.find((c) => c.name === "ct0")).toBeDefined();
        expect(filtered.find((c) => c.name === "auth")).toBeDefined();
        expect(filtered.find((c) => c.domain === ".arkoselabs.com")).toBeUndefined();
    });

    // Extra: detectAuthExpired returns false on normal page
    it("detectAuthExpired returns false on normal /home page", async () => {
        const mockPage = {
            url: () => "https://twitter.com/home",
        };

        const result = await adapter.detectAuthExpired(mockPage as any);
        expect(result).toBe(false);
    });

    // Extra: getScrollConfig returns valid defaults
    it("getScrollConfig returns valid ScrollConfig defaults", () => {
        const config = adapter.getScrollConfig();
        expect(config.max_scrolls_per_session).toBe(100);
        expect(config.max_session_duration_ms).toBe(300_000);
        expect(config.scroll_pause_min_ms).toBe(2000);
    });
});
