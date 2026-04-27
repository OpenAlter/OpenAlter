// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — PlatformAdapter interface
 *
 * Defines the contract that platform-specific adapters (Twitter, etc.) must implement.
 * Enables future support for additional platforms without modifying core scraping logic.
 */

import type { Page, BrowserContext, Response } from "playwright";
import type { ScraperNormalizedPost, NormalizedComment, Cookie } from "../types/post.js";
import type { ScrollConfig, ScrapeTarget } from "../types/config.js";

export interface DataCallback {
    onPost: (post: ScraperNormalizedPost) => void;
    onComments: (postId: string, comments: NormalizedComment[]) => void;
}

export interface PlatformAdapter {
    readonly platform: string;
    readonly loginUrl: string;
    readonly feedUrl: string;
    readonly cookieDomains: string[];

    // Login
    detectLoginSuccess(page: Page): Promise<boolean>;
    extractCookies(context: BrowserContext): Promise<Cookie[]>;
    filterCookies(cookies: Cookie[]): Cookie[];

    // Data collection
    setupInterceptors(page: Page, onData: DataCallback): void;
    isRelevantResponse(url: string): boolean;
    navigateToTarget(page: Page, target: ScrapeTarget): Promise<void>;

    // Human simulation config
    getScrollConfig(): ScrollConfig;

    // Health
    detectAuthExpired(page: Page, response?: Response): Promise<boolean>;
    detectRateLimit(response: Response): boolean;
}
