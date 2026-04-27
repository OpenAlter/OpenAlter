// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — TwitterAdapter
 *
 * REVIEW FIX #3: Full adapter implementation with orchestration flow.
 * REVIEW FIX #5: AUTH_EXPIRED detection via URL, HTTP 401, GraphQL error 32/326.
 *
 * Implements PlatformAdapter interface for Twitter/X.
 */

import type { Page, BrowserContext, Response } from "playwright";
import type { PlatformAdapter, DataCallback } from "../interface.js";
import type { Cookie } from "../../types/post.js";
import type { ScrollConfig, ScrapeTarget } from "../../types/config.js";
import { setupGraphQLInterceptor } from "./interceptor.js";
import { matchEndpoint } from "./endpoints.js";
import { ScrollConfigSchema } from "../../types/config.js";

export class TwitterAdapter implements PlatformAdapter {
    readonly platform = "twitter";
    readonly loginUrl = "https://twitter.com/i/flow/login";
    readonly feedUrl = "https://twitter.com/home";
    readonly cookieDomains = [".twitter.com", ".x.com"];

    // ── Login ──

    async detectLoginSuccess(page: Page): Promise<boolean> {
        // Twitter redirects to /home after successful login
        const url = page.url();
        return url.includes("/home") && !url.includes("/login");
    }

    async extractCookies(context: BrowserContext): Promise<Cookie[]> {
        return (await context.cookies()) as Cookie[];
    }

    filterCookies(cookies: Cookie[]): Cookie[] {
        return cookies.filter((c) =>
            this.cookieDomains.some(
                (domain) => c.domain === domain || c.domain.endsWith(domain),
            ),
        );
    }

    // ── Data collection ──

    setupInterceptors(page: Page, onData: DataCallback): void {
        setupGraphQLInterceptor(page, onData, new Set());
    }

    isRelevantResponse(url: string): boolean {
        return matchEndpoint(url) !== null;
    }

    /**
     * Navigate to target URL based on ScrapeTarget type.
     *
     * Orchestration flow per target:
     * 1. navigateToTarget(page, target)  — loads the page
     * 2. Wait for page.load + 3s settle  — let GraphQL fire
     * 3. scroller.scrollLoop()           — scroll + intercept
     * 4. Cooldown 10-30s                 — between targets
     */
    async navigateToTarget(page: Page, target: ScrapeTarget): Promise<void> {
        switch (target.type) {
            case "home_feed":
                await page.goto("https://twitter.com/home", {
                    waitUntil: "domcontentloaded",
                });
                break;
            case "home_latest":
                await page.goto("https://twitter.com/home", {
                    waitUntil: "domcontentloaded",
                });
                // Click "Following" tab to switch to chronological
                try {
                    await page.click('[role="tab"]:has-text("Following")', {
                        timeout: 5000,
                    });
                } catch {
                    // Tab may already be active or layout changed — continue
                }
                break;
            case "list":
                await page.goto(
                    `https://twitter.com/i/lists/${target.list_id}`,
                    { waitUntil: "domcontentloaded" },
                );
                break;
            case "search":
                await page.goto(
                    `https://twitter.com/search?q=${encodeURIComponent(target.query)}&src=typed_query`,
                    { waitUntil: "domcontentloaded" },
                );
                break;
            case "bookmarks":
                await page.goto("https://twitter.com/i/bookmarks", {
                    waitUntil: "domcontentloaded",
                });
                break;
            case "user_profile":
                await page.goto(`https://twitter.com/${target.username}`, {
                    waitUntil: "domcontentloaded",
                });
                break;
        }
    }

    // ── Config ──

    getScrollConfig(): ScrollConfig {
        return ScrollConfigSchema.parse({});
    }

    // ── Health (REVIEW FIX #5) ──

    /**
     * Detect expired authentication.
     *
     * Checks 5 signals:
     * 1. URL redirect to /login or /account/suspended
     * 2. HTTP 401 Unauthorized
     * 3. GraphQL error code 32 ("Could not authenticate you")
     * 4. GraphQL error code 326 (account locked/suspended)
     * 5. DOM "Something went wrong" fallback (not implemented here — would need page.locator)
     */
    async detectAuthExpired(
        page: Page,
        response?: Response,
    ): Promise<boolean> {
        // Signal 1: URL redirect to login
        const url = page.url();
        if (url.includes("/login") || url.includes("/account/suspended")) {
            return true;
        }

        // Signal 2: HTTP 401 on GraphQL response
        if (response && response.status() === 401) {
            return true;
        }

        // Signal 3 & 4: GraphQL error codes 32 (auth) or 326 (locked)
        if (response && response.status() === 200) {
            try {
                const json = (await response.json()) as any;
                const errors = json?.errors;
                if (Array.isArray(errors)) {
                    for (const err of errors) {
                        if (err.code === 32 || err.code === 326) return true;
                    }
                }
            } catch {
                // Body read failed — not an auth error
            }
        }

        return false;
    }

    detectRateLimit(response: Response): boolean {
        return response.status() === 429;
    }
}
