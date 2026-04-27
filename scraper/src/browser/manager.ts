// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — BrowserManager
 *
 * Playwright browser/context lifecycle management.
 *
 * Key design decisions:
 * - Disk cache enabled (NO asset blocking via page.route().abort())
 * - Video autoplay disabled via --autoplay-policy=user-gesture-required
 * - Stealth patches applied to every page
 * - Cookie injection via Playwright's native context.addCookies()
 */

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { BrowserFingerprint } from "../types/config.js";
import type { Cookie } from "../types/post.js";
import { applyStealthPatches } from "./stealth.js";

/**
 * Launch args applied in both headful and headless modes.
 * These hide automation indicators without blocking assets.
 */
const LAUNCH_ARGS = [
    "--disable-blink-features=AutomationControlled",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--autoplay-policy=user-gesture-required",
];

export interface BrowserLaunchOptions {
    /** false = headless (scraping), true = headful (login via VNC) */
    headless: boolean;
    /** Browser fingerprint: UA, viewport, timezone, locale */
    fingerprint: BrowserFingerprint;
    /** Optional cookies to inject at launch */
    cookies?: Cookie[];
    /** DISPLAY env var for headful mode (e.g. ":1" for Xvnc) */
    displayEnv?: string;
}

export interface BrowserLaunchResult {
    browser: Browser;
    context: BrowserContext;
    page: Page;
}

export class BrowserManager {
    private browser: Browser | null = null;
    private context: BrowserContext | null = null;

    /**
     * Launch browser with fingerprint config and optional cookies.
     */
    async launch(options: BrowserLaunchOptions): Promise<BrowserLaunchResult> {
        const { headless, fingerprint, cookies, displayEnv } = options;

        // Build env for headful mode (VNC)
        const env: Record<string, string> = { ...process.env } as Record<string, string>;
        if (displayEnv) {
            env.DISPLAY = displayEnv;
        }

        // Launch Chromium
        this.browser = await chromium.launch({
            headless,
            args: LAUNCH_ARGS,
            env,
        });

        // Create context with fingerprint — disk cache enabled, NO asset blocking
        this.context = await this.browser.newContext({
            userAgent: fingerprint.user_agent,
            viewport: fingerprint.viewport,
            timezoneId: fingerprint.timezone,
            locale: fingerprint.locale,
        });

        // Inject cookies if provided
        if (cookies && cookies.length > 0) {
            await this.injectCookies(this.context, cookies);
        }

        // Create page + apply stealth
        const page = await this.context.newPage();
        await applyStealthPatches(page);

        return { browser: this.browser, context: this.context, page };
    }

    /**
     * Inject cookies into an existing browser context.
     * Converts our Cookie type to Playwright's expected format.
     */
    async injectCookies(context: BrowserContext, cookies: Cookie[]): Promise<void> {
        const playwrightCookies = cookies.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            expires: c.expires ?? -1,
            httpOnly: c.httpOnly ?? false,
            secure: c.secure ?? false,
            sameSite: (c.sameSite ?? "Lax") as "Strict" | "Lax" | "None",
        }));

        await context.addCookies(playwrightCookies);
    }

    /**
     * Close browser and all contexts gracefully.
     */
    async close(): Promise<void> {
        if (this.context) {
            try {
                await this.context.close();
            } catch {
                // Context may already be closed
            }
            this.context = null;
        }

        if (this.browser) {
            try {
                await this.browser.close();
            } catch {
                // Browser may already be closed
            }
            this.browser = null;
        }
    }
}
