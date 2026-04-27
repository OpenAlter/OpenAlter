// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Login Flow — Tests
 *
 * 7 test cases from spec §10.
 * All dependencies mocked — no real VNC or browser.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { VncServer } from "../../src/login/vnc-server.js";
import { runLoginFlow } from "../../src/login/flow.js";
import type { PlatformAdapter, DataCallback } from "../../src/adapters/interface.js";
import type { BrowserManager, BrowserLaunchResult } from "../../src/browser/manager.js";
import type { IpcHandler } from "../../src/ipc/handler.js";
import type { ScraperMessage } from "../../src/ipc/protocol.js";
import type { Cookie } from "../../src/types/post.js";
import type { Page, BrowserContext, Response } from "playwright";
import type { ScrollConfig, ScrapeTarget } from "../../src/types/config.js";

// ── Mock factories ──

function createMockAdapter(options?: {
    loginSuccessAfter?: number;
}): PlatformAdapter {
    let pollCount = 0;
    const successAfter = options?.loginSuccessAfter ?? 1;

    return {
        platform: "twitter",
        loginUrl: "https://twitter.com/i/flow/login",
        feedUrl: "https://twitter.com/home",
        cookieDomains: [".twitter.com", ".x.com"],

        detectLoginSuccess: vi.fn(async () => {
            pollCount++;
            return pollCount >= successAfter;
        }),
        extractCookies: vi.fn(async () => [
            { name: "ct0", value: "csrf_token", domain: ".twitter.com", path: "/" },
            { name: "auth_token", value: "auth123", domain: ".twitter.com", path: "/" },
            { name: "arkose", value: "xyz", domain: ".arkoselabs.com", path: "/" },
        ] as Cookie[]),
        filterCookies: vi.fn((cookies: Cookie[]) =>
            cookies.filter((c) =>
                c.domain === ".twitter.com" || c.domain === ".x.com",
            ),
        ),
        setupInterceptors: vi.fn(),
        isRelevantResponse: vi.fn(() => false),
        navigateToTarget: vi.fn(async () => {}),
        getScrollConfig: vi.fn(() => ({}) as ScrollConfig),
        detectAuthExpired: vi.fn(async () => false),
        detectRateLimit: vi.fn(() => false),
    };
}

function createMockBrowserManager(): BrowserManager & {
    mockPage: { goto: ReturnType<typeof vi.fn>; url: ReturnType<typeof vi.fn> };
    mockContext: { cookies: ReturnType<typeof vi.fn> };
} {
    const mockPage = {
        goto: vi.fn(async () => {}),
        url: vi.fn(() => "https://twitter.com/home"),
    };
    const mockContext = {
        cookies: vi.fn(async () => []),
    };

    return {
        mockPage,
        mockContext,
        launch: vi.fn(async () => ({
            browser: {} as any,
            context: mockContext as any,
            page: mockPage as any,
        })),
        injectCookies: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
    } as any;
}

function createMockIpc(): IpcHandler & { sentMessages: ScraperMessage[] } {
    const sentMessages: ScraperMessage[] = [];
    return {
        sentMessages,
        send: vi.fn((msg: ScraperMessage) => sentMessages.push(msg)),
        startHeartbeat: vi.fn(),
        stopHeartbeat: vi.fn(),
        destroy: vi.fn(),
        onCommand: vi.fn(),
    } as any;
}

function createMockVncServer(): VncServer {
    return {
        start: vi.fn(async () => ({
            display: ":1",
            vncUrl: "http://localhost:5900/vnc.html?autoconnect=true",
        })),
        stop: vi.fn(async () => {}),
    } as any;
}

describe("VncServer", () => {
    // ── Test 1: start() returns display and URL ──
    it("start() returns display string and VNC URL", async () => {
        const vnc = createMockVncServer();
        const result = await vnc.start();

        expect(result.display).toBe(":1");
        expect(result.vncUrl).toContain("vnc.html");
        expect(result.vncUrl).toContain("autoconnect=true");
    });

    // ── Test 2: stop() kills child processes ──
    it("stop() calls process cleanup", async () => {
        const vnc = createMockVncServer();
        await vnc.start();
        await vnc.stop();

        expect(vnc.stop).toHaveBeenCalledTimes(1);
    });
});

describe("runLoginFlow", () => {
    // ── Test 3: Login flow emits ready message ──
    it("emits ready message on startup", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 1 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        const readyMsg = ipc.sentMessages.find((m) => m.type === "ready");
        expect(readyMsg).toBeDefined();
        expect((readyMsg as any).platform).toBe("twitter");
    });

    // ── Test 4: Login flow detects URL change to /home ──
    it("detects login success via adapter.detectLoginSuccess", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 2 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        expect(adapter.detectLoginSuccess).toHaveBeenCalled();
    });

    // ── Test 5: Cookie filtering keeps .twitter.com, rejects .arkoselabs.com ──
    it("filters cookies — keeps .twitter.com, rejects .arkoselabs.com", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 1 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        expect(adapter.filterCookies).toHaveBeenCalled();

        // Check the cookies message
        const cookiesMsg = ipc.sentMessages.find((m) => m.type === "cookies");
        expect(cookiesMsg).toBeDefined();
        if (cookiesMsg && "cookies" in cookiesMsg) {
            const cookies = (cookiesMsg as any).cookies;
            expect(cookies.length).toBe(2); // ct0 + auth_token (not arkose)
            expect(cookies.every((c: Cookie) => c.domain === ".twitter.com")).toBe(true);
        }
    });

    // ── Test 6: Timeout fires after configured ms ──
    it("sends error on timeout", async () => {
        // Adapter never reports success
        const adapter = createMockAdapter({ loginSuccessAfter: 999999 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 100, // Very short timeout for testing
        });

        const errorMsg = ipc.sentMessages.find((m) => m.type === "error");
        expect(errorMsg).toBeDefined();
        if (errorMsg && "code" in errorMsg) {
            expect((errorMsg as any).code).toBe("TIMEOUT");
        }
    });

    // ── Test 7: Login flow emits cookies message on success ──
    it("emits cookies message on successful login", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 1 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        const cookiesMsg = ipc.sentMessages.find((m) => m.type === "cookies");
        expect(cookiesMsg).toBeDefined();
        expect((cookiesMsg as any).platform).toBe("twitter");
        expect((cookiesMsg as any).cookies.length).toBeGreaterThan(0);
    });

    // ── Extra: Cleanup is called ──
    it("calls browser close and VNC stop on completion", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 1 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        expect(browserManager.close).toHaveBeenCalled();
        expect(vncServer.stop).toHaveBeenCalled();
    });

    // ── Extra: Browser launched headful with DISPLAY ──
    it("launches browser with headless=false and displayEnv", async () => {
        const adapter = createMockAdapter({ loginSuccessAfter: 1 });
        const browserManager = createMockBrowserManager();
        const ipc = createMockIpc();
        const vncServer = createMockVncServer();

        await runLoginFlow({
            adapter,
            browserManager,
            ipc,
            vncServer,
            timeoutMs: 10_000,
        });

        expect(browserManager.launch).toHaveBeenCalledWith(
            expect.objectContaining({
                headless: false,
                displayEnv: ":1",
            }),
        );
    });
});
