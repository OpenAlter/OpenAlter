// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Anti-detection stealth patches
 *
 * Applied to every page before navigation.
 * Hides Playwright/automation artifacts from Twitter's bot detection.
 *
 * NO external dependencies (no puppeteer-extra-plugin-stealth, no ghost-cursor).
 */

import type { Page } from "playwright";

export async function applyStealthPatches(page: Page): Promise<void> {
    // 1. navigator.webdriver = false
    // Playwright sets this to true — Twitter checks it
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", {
            get: () => false,
        });
    });

    // 2. Chrome runtime mock
    // Real Chrome has window.chrome.runtime — Playwright doesn't
    await page.addInitScript(() => {
        (window as any).chrome = {
            runtime: {},
            loadTimes: () => ({}),
            csi: () => ({}),
        };
    });

    // 3. Permissions API mock
    // Prevent notification permission prompt detection
    await page.addInitScript(() => {
        const originalQuery = window.navigator.permissions.query.bind(
            window.navigator.permissions,
        );
        window.navigator.permissions.query = (params: any) => {
            if (params.name === "notifications") {
                return Promise.resolve({ state: "denied" } as PermissionStatus);
            }
            return originalQuery(params);
        };
    });

    // 4. Remove Playwright-specific properties from navigator
    await page.addInitScript(() => {
        // Some bot detectors check for __playwright or __pw_manual
        const propsToDelete = ["__playwright", "__pw_manual"];
        for (const prop of propsToDelete) {
            if (prop in navigator) {
                Object.defineProperty(navigator, prop, { get: () => undefined });
            }
        }
    });

    // 5. Override navigator.plugins to look like real Chrome
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "plugins", {
            get: () => [
                { name: "Chrome PDF Plugin", filename: "internal-pdf-viewer" },
                { name: "Chrome PDF Viewer", filename: "mhjfbmdgcfjbbpaeojofohoefgiehjai" },
                { name: "Native Client", filename: "internal-nacl-plugin" },
            ],
        });
    });

    // 6. Override navigator.languages
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "languages", {
            get: () => ["en-US", "en", "cs"],
        });
    });
}
