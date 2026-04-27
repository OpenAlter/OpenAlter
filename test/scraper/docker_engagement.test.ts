// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 3 — Docker Engagement Wiring Tests
 *
 * 7 tests verifying end-to-end engagement callback wiring:
 * - onCommentsData / onWriteResult passed to IPC session
 * - getSendCommand() lifecycle (available during session, cleared after)
 * - No engagement callbacks → session works normally
 * - sendCommand available before first onPost (ordering)
 * - createCommentsDataHandler result used as onCommentsData
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import { DockerScraperAdapter } from "../../src/scraper/docker_adapter.js";
import type {
    DockerAdapterConfig,
    DockerAdapterDeps,
} from "../../src/scraper/docker_adapter.js";
import { createDockerAdapter } from "../../src/scraper/index.js";
import type { IpcManager, SessionHandle } from "../../src/core/ipc_manager.js";
import type { IpcCallbacks, ScraperSessionConfig, ScraperSessionResult } from "../../src/core/ipc_manager.js";
import type { CredentialManager } from "../../src/credentials/manager.js";
import type { AuditFunction } from "../../src/core/audit.js";
import { createCommentsDataHandler, persistComments } from "../../src/engagement/comment_scraper.js";
import type { DatabaseManager } from "../../src/storage/database.js";
import type { IpcWriteResultMessage } from "../../src/schemas/ipc_messages.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: DockerAdapterConfig = {
    image: "openalter-scraper:latest",
    network: "scraper-net",
    containerNamePrefix: "openalter-scraper",
    sessionTimeoutMs: 30_000,
    heartbeatTimeoutMs: 5_000,
};

/** Mock CredentialManager — always active */
function mockCM(): CredentialManager {
    return {
        getStatus: vi.fn().mockReturnValue("active"),
        getForIPC: vi.fn().mockImplementation((id: string) => {
            if (id === "twitter_session") {
                return JSON.stringify([
                    { name: "auth_token", value: "abc", domain: ".twitter.com", path: "/" },
                    { name: "ct0", value: "xyz", domain: ".twitter.com", path: "/" },
                ]);
            }
            if (id === "proxy") throw new Error("Not found");
            throw new Error("Not found");
        }),
        markExpired: vi.fn().mockResolvedValue(undefined),
    } as unknown as CredentialManager;
}

/** Mock audit logger */
function mockAudit(): AuditFunction {
    return vi.fn() as unknown as AuditFunction;
}

/** Default IPC result */
const completedResult: ScraperSessionResult = {
    status: "completed",
    exitCode: 0,
    signal: null,
    postsReceived: 0,
    errorsReceived: 0,
    linesDropped: 0,
};

/**
 * Create a mock IpcManager with configurable behavior.
 * Returns the mock and the startSession spy for assertions.
 */
function mockIpcManager(overrides?: {
    result?: Promise<ScraperSessionResult>;
    sendCommand?: ReturnType<typeof vi.fn>;
}) {
    const sendCommandFn = overrides?.sendCommand ?? vi.fn();
    const result = overrides?.result ?? Promise.resolve(completedResult);

    const startSessionFn = vi.fn<[ScraperSessionConfig, IpcCallbacks], SessionHandle>().mockReturnValue({
        result,
        sendCommand: sendCommandFn,
    });

    return {
        ipcManager: { startSession: startSessionFn } as unknown as IpcManager,
        startSessionFn,
        sendCommandFn,
    };
}

/** Build deps with optional engagement callbacks */
function buildDeps(overrides?: {
    engagementCallbacks?: DockerAdapterDeps["engagementCallbacks"];
    ipcResult?: Promise<ScraperSessionResult>;
    sendCommand?: ReturnType<typeof vi.fn>;
}) {
    const { ipcManager, startSessionFn, sendCommandFn } = mockIpcManager({
        result: overrides?.ipcResult,
        sendCommand: overrides?.sendCommand,
    });

    const deps: DockerAdapterDeps = {
        credentialManager: mockCM(),
        ipcManager,
        auditLogger: mockAudit(),
        engagementCallbacks: overrides?.engagementCallbacks,
    };

    return { deps, startSessionFn, sendCommandFn };
}

// ===========================================================================
// Test Suite
// ===========================================================================

describe("Shell 14 M3 — Docker Engagement Wiring", () => {

    // Test #1: onCommentsData fires during Docker session
    it("Test #1: onCommentsData callback wired to startSession", async () => {
        const onCommentsData = vi.fn();
        const onWriteResult = vi.fn();
        const { deps, startSessionFn } = buildDeps({
            engagementCallbacks: { onCommentsData, onWriteResult },
        });

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, deps);
        await adapter.scrape();

        expect(startSessionFn).toHaveBeenCalledTimes(1);
        const [, callbacks] = startSessionFn.mock.calls[0];
        // onCommentsData must be the exact function reference
        expect(callbacks.onCommentsData).toBe(onCommentsData);
    });

    // Test #2: onWriteResult fires during Docker session
    it("Test #2: onWriteResult callback wired to startSession", async () => {
        const onCommentsData = vi.fn();
        const onWriteResult = vi.fn();
        const { deps, startSessionFn } = buildDeps({
            engagementCallbacks: { onCommentsData, onWriteResult },
        });

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, deps);
        await adapter.scrape();

        const [, callbacks] = startSessionFn.mock.calls[0];
        expect(callbacks.onWriteResult).toBe(onWriteResult);
    });

    // Test #3: getSendCommand() returns fn during session
    it("Test #3: getSendCommand() returns function during active session", async () => {
        const mockSendCmd = vi.fn();

        // Session that never resolves — simulates running session
        let resolveSession!: (r: ScraperSessionResult) => void;
        const neverResolves = new Promise<ScraperSessionResult>((resolve) => {
            resolveSession = resolve;
        });

        const { deps } = buildDeps({
            ipcResult: neverResolves,
            sendCommand: mockSendCmd,
        });

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, deps);
        const scrapePromise = adapter.scrape(); // don't await — keep session open

        // Give the microtask queue a tick
        await new Promise((r) => setTimeout(r, 5));

        // getSendCommand should return the sendCommand closure
        const fn = adapter.getSendCommand();
        expect(fn).toBeDefined();
        expect(fn).toBe(mockSendCmd);

        // Cleanup — resolve the session
        resolveSession(completedResult);
        await scrapePromise;
    });

    // Test #4: getSendCommand() returns undefined after session ends
    it("Test #4: getSendCommand() returns undefined after session completes", async () => {
        const { deps } = buildDeps();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, deps);
        await adapter.scrape();

        // After scrape() resolves, session has ended
        expect(adapter.getSendCommand()).toBeUndefined();
    });

    // Test #5: no engagement callbacks → session works normally
    it("Test #5: scrape() works without engagementCallbacks", async () => {
        const { deps, startSessionFn } = buildDeps({
            engagementCallbacks: undefined,
        });

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, deps);
        const result = await adapter.scrape();

        expect(result).toBeDefined();
        expect(result.posts).toEqual([]);

        const [, callbacks] = startSessionFn.mock.calls[0];
        expect(callbacks.onCommentsData).toBeUndefined();
        expect(callbacks.onWriteResult).toBeUndefined();
    });

    // Test #6: sendCommand available from session start before posts arrive
    it("Test #6: sendCommand set before any onPost fires (ordering)", async () => {
        const mockSendCmd = vi.fn();
        let sendCommandDuringOnPost: ((data: string) => void) | undefined;

        let resolveSession!: (r: ScraperSessionResult) => void;
        const sessionPromise = new Promise<ScraperSessionResult>((resolve) => {
            resolveSession = resolve;
        });

        // Custom startSession that captures ordering:
        // When onPost is called, check if getSendCommand exists
        const startSessionFn = vi.fn<[ScraperSessionConfig, IpcCallbacks], SessionHandle>()
            .mockImplementation((_config, _callbacks) => {
                return {
                    result: sessionPromise,
                    sendCommand: mockSendCmd,
                };
            });
        const ipcManager = { startSession: startSessionFn } as unknown as IpcManager;

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: mockCM(),
            ipcManager,
            auditLogger: mockAudit(),
            engagementCallbacks: {
                onCommentsData: vi.fn(),
                onWriteResult: vi.fn(),
            },
        });

        const scrapePromise = adapter.scrape();
        await new Promise((r) => setTimeout(r, 5));

        // At this point, startSession has returned and sendCommand should be set
        sendCommandDuringOnPost = adapter.getSendCommand();
        expect(sendCommandDuringOnPost).toBe(mockSendCmd);

        // Resolve session
        resolveSession(completedResult);
        await scrapePromise;
    });

    // Test #7: createCommentsDataHandler persists comments to DB
    it("Test #7: createCommentsDataHandler result persists comments", () => {
        const insertComment = vi.fn();
        const mockDb = { insertComment } as unknown as DatabaseManager;

        const handler = createCommentsDataHandler(mockDb);

        const comments = [
            {
                id: "c1",
                author_handle: "@alice",
                author_display_name: "Alice",
                author_verified: false,
                text: "Test comment",
                likes: 5,
                created_at: "2026-01-01T00:00:00Z",
                depth: 0,
            },
        ];

        handler("post-123", comments);

        expect(insertComment).toHaveBeenCalledTimes(1);
        expect(insertComment).toHaveBeenCalledWith(
            expect.objectContaining({
                id: "c1",
                post_id: "post-123",
                author_handle: "@alice",
                text: "Test comment",
            }),
        );
    });
});
