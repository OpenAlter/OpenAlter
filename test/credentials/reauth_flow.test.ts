// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 3 — Re-auth Flow Tests
 *
 * Tests #5–#9 from M3 test matrix.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Readable, PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import type { ChildProcess, SpawnOptions } from "node:child_process";

import { startReauthFlow } from "../../src/credentials/reauth_flow.js";
import type { CredentialManager } from "../../src/credentials/manager.js";

// ── Mock CredentialManager ──

function createMockManager(
    overrides: Partial<CredentialManager> = {},
): CredentialManager {
    return {
        initialize: vi.fn(),
        get: vi.fn(),
        getForIPC: vi.fn(),
        set: vi.fn(),
        markExpired: vi.fn(),
        delete: vi.fn(),
        list: vi.fn(),
        getStatus: vi.fn(),
        repair: vi.fn(),
        ...overrides,
    } as unknown as CredentialManager;
}

// ── Mock ChildProcess factory ──

function createMockChild(
    stdoutLines: string[],
    delayMs: number = 5,
): ChildProcess {
    const stdout = new PassThrough();
    const stderr = new PassThrough();

    const child = Object.assign(new EventEmitter(), {
        stdout,
        stderr,
        stdin: { write: vi.fn(), end: vi.fn(), destroy: vi.fn() },
        kill: vi.fn(),
        pid: 12345,
        exitCode: null,
        killed: false,
        connected: true,
        signalCode: null,
        spawnArgs: [],
        spawnfile: "",
    }) as unknown as ChildProcess;

    // Emit lines after a short delay
    setTimeout(() => {
        for (const line of stdoutLines) {
            stdout.write(line + "\n");
        }
        // Close stdout after all lines
        setTimeout(() => {
            stdout.end();
            child.emit("exit", 0, null);
            child.emit("close", 0, null);
        }, delayMs);
    }, delayMs);

    return child;
}

describe("Shell 12 M3: Re-auth Flow", () => {
    let mockManager: CredentialManager;
    let mockAudit: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        mockManager = createMockManager();
        mockAudit = vi.fn();
    });

    // ── Test #5: happy path ──
    it("startReauthFlow happy path returns { success: true }", async () => {
        const cookies = [
            { name: "auth_token", value: "new-abc", domain: ".twitter.com", path: "/" },
            { name: "ct0", value: "new-xyz", domain: ".twitter.com", path: "/" },
        ];
        const mockChild = createMockChild([
            '{"type":"ready"}',
            `{"type":"cookies","platform":"twitter","cookies":${JSON.stringify(cookies)},"handle":"@testuser"}`,
        ]);

        const mockSpawn = vi.fn().mockReturnValue(mockChild);

        const result = await startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: mockSpawn as any,
            containerReadyTimeoutMs: 2000,
            timeoutMs: 5000,
        });

        expect(result.success).toBe(true);
        expect(result.handle).toBe("@testuser");
    });

    // ── Test #6: container timeout (never sends ready) ──
    it("container timeout returns { success: false, error: timeout }", async () => {
        // Create a child that never sends any messages
        const stdout = new PassThrough();
        const stderr = new PassThrough();

        const mockChild = Object.assign(new EventEmitter(), {
            stdout,
            stderr,
            stdin: { write: vi.fn(), end: vi.fn(), destroy: vi.fn() },
            kill: vi.fn(() => {
                stdout.end();
            }),
            pid: 12345,
            exitCode: null,
            killed: false,
            connected: true,
            signalCode: null,
            spawnArgs: [],
            spawnfile: "",
        }) as unknown as ChildProcess;

        const mockSpawn = vi.fn().mockReturnValue(mockChild);

        const result = await startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: mockSpawn as any,
            containerReadyTimeoutMs: 100, // Fast for test
            timeoutMs: 200,
        });

        expect(result.success).toBe(false);
        expect(result.error).toContain("timeout");
    });

    // ── Test #7: cookies captured → credentialManager.set() called ──
    it("cookies captured → credentialManager.set() called with twitter_session", async () => {
        const cookies = [
            { name: "auth_token", value: "captured-abc", domain: ".twitter.com", path: "/" },
            { name: "ct0", value: "captured-xyz", domain: ".twitter.com", path: "/" },
        ];
        const mockChild = createMockChild([
            '{"type":"ready"}',
            `{"type":"cookies","platform":"twitter","cookies":${JSON.stringify(cookies)},"handle":"@captureduser"}`,
        ]);

        const mockSpawn = vi.fn().mockReturnValue(mockChild);

        await startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: mockSpawn as any,
            containerReadyTimeoutMs: 2000,
            timeoutMs: 5000,
        });

        expect(mockManager.set).toHaveBeenCalledWith(
            "twitter_session",
            "twitter_session",
            JSON.stringify(cookies),
            expect.objectContaining({ associated_handle: "@captureduser" }),
        );
    });

    // ── Test #8: reauth_started audit event ──
    it("reauth_started audit event is logged", async () => {
        const mockChild = createMockChild([
            '{"type":"ready"}',
            '{"type":"cookies","platform":"twitter","cookies":[{"name":"auth_token","value":"a","domain":".x.com","path":"/"}],"handle":"@user"}',
        ]);
        const mockSpawn = vi.fn().mockReturnValue(mockChild);

        await startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: mockSpawn as any,
            containerReadyTimeoutMs: 2000,
            timeoutMs: 5000,
        });

        expect(mockAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "credential.reauth_started",
            }),
        );
    });

    // ── onReady fires after the ready signal but before cookies arrive ──
    it("onReady is invoked between {type:ready} and {type:cookies}", async () => {
        // Emit ready and cookies on separate ticks so we can assert ordering.
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), {
            stdout,
            stderr,
            stdin: { write: vi.fn(), end: vi.fn(), destroy: vi.fn() },
            kill: vi.fn(),
            pid: 12345,
            exitCode: null,
            killed: false,
            connected: true,
            signalCode: null,
            spawnArgs: [],
            spawnfile: "",
        }) as unknown as ChildProcess;

        let onReadyCalled = false;
        let cookiesArrivedAfterReady = false;

        const flowPromise = startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: vi.fn().mockReturnValue(child) as any,
            containerReadyTimeoutMs: 1000,
            timeoutMs: 2000,
            onReady: () => {
                onReadyCalled = true;
            },
        });

        // Tick 1: emit ready
        await new Promise((r) => setTimeout(r, 5));
        stdout.write('{"type":"ready"}\n');

        // Tick 2: emit cookies AFTER onReady has had a chance to fire
        await new Promise((r) => setTimeout(r, 20));
        cookiesArrivedAfterReady = onReadyCalled;
        stdout.write(
            '{"type":"cookies","platform":"twitter","cookies":[{"name":"auth_token","value":"x","domain":".x.com","path":"/"}],"handle":"@user"}\n',
        );
        await new Promise((r) => setTimeout(r, 5));
        stdout.end();
        child.emit("exit", 0, null);

        const result = await flowPromise;

        expect(result.success).toBe(true);
        expect(onReadyCalled).toBe(true);
        expect(cookiesArrivedAfterReady).toBe(true);
    });

    // ── Test #9: reauth_completed audit event ──
    it("reauth_completed audit event is logged with success", async () => {
        const mockChild = createMockChild([
            '{"type":"ready"}',
            '{"type":"cookies","platform":"twitter","cookies":[{"name":"auth_token","value":"b","domain":".x.com","path":"/"}],"handle":"@doneuser"}',
        ]);
        const mockSpawn = vi.fn().mockReturnValue(mockChild);

        await startReauthFlow({
            credentialManager: mockManager,
            audit: mockAudit,
            spawnFn: mockSpawn as any,
            containerReadyTimeoutMs: 2000,
            timeoutMs: 5000,
        });

        expect(mockAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "credential.reauth_completed",
                metadata: expect.objectContaining({ success: true }),
            }),
        );
    });
});
