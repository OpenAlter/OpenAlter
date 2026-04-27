// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Login Flow Orchestration
 *
 * Coordinates VNC server, headful browser, and IPC to enable
 * manual operator authentication for Twitter.
 *
 * Flow:
 * 1. VNC start → browser launch headful (DISPLAY=:1)
 * 2. Navigate to adapter.loginUrl
 * 3. IPC send ReadyMsg
 * 4. Poll detectLoginSuccess every 2s
 * 5. On success: extractCookies → filterCookies → IPC send CookiesMsg
 * 6. Cleanup: browser close, VNC stop
 *
 * Security: Operator authenticates manually — no credential storage.
 */

import type { PlatformAdapter } from "../adapters/interface.js";
import type { BrowserManager } from "../browser/manager.js";
import { DEFAULT_FINGERPRINT } from "../browser/fingerprint.js";
import type { IpcHandler } from "../ipc/handler.js";
import type { VncServer } from "./vnc-server.js";

const DEFAULT_TIMEOUT_MS = 600_000; // 10 minutes
const POLL_INTERVAL_MS = 2000;

export interface LoginFlowOptions {
    adapter: PlatformAdapter;
    browserManager: BrowserManager;
    ipc: IpcHandler;
    vncServer: VncServer;
    timeoutMs?: number;
}

/**
 * Run the login flow:
 * - Start VNC → Launch headful browser on VNC display
 * - Navigate to Twitter login → Wait for operator to authenticate
 * - Extract and filter cookies → Send to Core via IPC
 * - Cleanup
 *
 * Throws on timeout (default 10 minutes).
 */
export async function runLoginFlow(options: LoginFlowOptions): Promise<void> {
    const {
        adapter,
        browserManager,
        ipc,
        vncServer,
        timeoutMs = DEFAULT_TIMEOUT_MS,
    } = options;

    // 1. Start VNC
    const { display } = await vncServer.start();

    try {
        // 2. Launch headful browser on the VNC display
        const { page, context } = await browserManager.launch({
            headless: false,
            fingerprint: DEFAULT_FINGERPRINT,
            displayEnv: display,
        });

        // 3. Navigate to login page
        await page.goto(adapter.loginUrl, { waitUntil: "domcontentloaded" });

        // 4. IPC: notify Core that login UI is ready
        ipc.send({ type: "ready", platform: adapter.platform });

        // 5. Poll for login success with timeout
        const loginSucceeded = await pollLoginSuccess(
            adapter,
            page,
            timeoutMs,
        );

        if (loginSucceeded) {
            // 6. Extract and filter cookies
            const allCookies = await adapter.extractCookies(context);
            const filtered = adapter.filterCookies(allCookies);

            // Extract handle from cookies or page if available
            let handle: string | undefined;
            try {
                // Try to get the screen name from the page URL
                const url = page.url();
                const match = url.match(/twitter\.com\/([^/?]+)/);
                if (match && match[1] !== "home" && match[1] !== "i") {
                    handle = `@${match[1]}`;
                }
            } catch {
                // Not critical — handle is optional
            }

            // 7. IPC: send cookies to Core
            ipc.send({
                type: "cookies",
                platform: "twitter",
                cookies: filtered,
                handle,
            });
        } else {
            // Timeout — notify Core
            ipc.send({
                type: "error",
                code: "TIMEOUT",
                message: `Login timed out after ${timeoutMs}ms`,
            });
        }

        // 8. Cleanup browser
        await browserManager.close();
    } finally {
        // Always stop VNC
        await vncServer.stop();
    }
}

/**
 * Poll adapter.detectLoginSuccess every POLL_INTERVAL_MS.
 * Returns true if login succeeds, false on timeout.
 */
async function pollLoginSuccess(
    adapter: PlatformAdapter,
    page: any,
    timeoutMs: number,
): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        try {
            const success = await adapter.detectLoginSuccess(page);
            if (success) return true;
        } catch {
            // Page might be navigating — ignore transient errors
        }

        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    return false;
}
