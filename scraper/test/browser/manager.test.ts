// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * BrowserManager + Stealth — Integration tests
 *
 * These tests launch a REAL Chromium instance.
 * All 6 test cases from spec §6.
 */

import { describe, it, expect, afterEach } from "vitest";
import { BrowserManager } from "../../src/browser/manager.js";
import { DEFAULT_FINGERPRINT } from "../../src/browser/fingerprint.js";

describe("BrowserManager", () => {
    let manager: BrowserManager;

    afterEach(async () => {
        if (manager) {
            await manager.close();
        }
    });

    // ── Test 1: Launch headless creates browser + context + page ──
    it("launches headless browser with context and page", async () => {
        manager = new BrowserManager();

        const { browser, context, page } = await manager.launch({
            headless: true,
            fingerprint: DEFAULT_FINGERPRINT,
        });

        expect(browser).toBeDefined();
        expect(browser.isConnected()).toBe(true);
        expect(context).toBeDefined();
        expect(page).toBeDefined();
        expect(page.isClosed()).toBe(false);
    });

    // ── Test 2: Cookie injection sets cookies on context ──
    it("injects cookies into browser context", async () => {
        manager = new BrowserManager();

        const testCookies = [
            {
                name: "ct0",
                value: "test_csrf_token",
                domain: ".twitter.com",
                path: "/",
                secure: true,
                httpOnly: true,
            },
            {
                name: "auth_token",
                value: "test_auth",
                domain: ".twitter.com",
                path: "/",
                secure: true,
                httpOnly: true,
            },
        ];

        const { context } = await manager.launch({
            headless: true,
            fingerprint: DEFAULT_FINGERPRINT,
            cookies: testCookies,
        });

        // Verify cookies were set
        const cookies = await context.cookies("https://twitter.com");
        const ct0 = cookies.find((c) => c.name === "ct0");
        const auth = cookies.find((c) => c.name === "auth_token");

        expect(ct0).toBeDefined();
        expect(ct0!.value).toBe("test_csrf_token");
        expect(auth).toBeDefined();
        expect(auth!.value).toBe("test_auth");
    });

    // ── Test 3: close() cleans up all resources ──
    it("close() cleans up browser and context", async () => {
        manager = new BrowserManager();

        const { browser } = await manager.launch({
            headless: true,
            fingerprint: DEFAULT_FINGERPRINT,
        });

        expect(browser.isConnected()).toBe(true);

        await manager.close();

        expect(browser.isConnected()).toBe(false);

        // Double close should not throw
        await manager.close();
    });

    // ── Test 4: Stealth patches set navigator.webdriver = false ──
    it("stealth patches hide navigator.webdriver", async () => {
        manager = new BrowserManager();

        const { page } = await manager.launch({
            headless: true,
            fingerprint: DEFAULT_FINGERPRINT,
        });

        const webdriver = await page.evaluate(() => (navigator as any).webdriver);
        expect(webdriver).toBe(false);
    });

    // ── Test 5: Viewport matches fingerprint config ──
    it("viewport matches fingerprint configuration", async () => {
        manager = new BrowserManager();

        const customFingerprint = {
            ...DEFAULT_FINGERPRINT,
            viewport: { width: 1366, height: 768 },
        };

        const { page } = await manager.launch({
            headless: true,
            fingerprint: customFingerprint,
        });

        const viewport = page.viewportSize();
        expect(viewport).toEqual({ width: 1366, height: 768 });
    });

    // ── Test 6: User-Agent matches fingerprint config ──
    it("user-agent matches fingerprint configuration", async () => {
        manager = new BrowserManager();

        const customUA = "Mozilla/5.0 (Test Shell Scraper)";
        const customFingerprint = {
            ...DEFAULT_FINGERPRINT,
            user_agent: customUA,
        };

        const { page } = await manager.launch({
            headless: true,
            fingerprint: customFingerprint,
        });

        const ua = await page.evaluate(() => navigator.userAgent);
        expect(ua).toBe(customUA);
    });
});
