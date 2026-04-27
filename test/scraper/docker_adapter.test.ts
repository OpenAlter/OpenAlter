// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 2 — DockerScraperAdapter + IPC startSession() Tests
 *
 * 16+ tests covering:
 * - DockerScraperAdapter: docker command assembly, credential checks, healthCheck
 * - IpcManager.startSession(): stdin lifecycle, sendCommand, backward compat
 * - createDockerAdapter factory
 *
 * Tests use real child processes (via Node.js -e scripts), matching the
 * existing IPC test pattern in test/core/ipc_manager.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as path from "node:path";

import { IpcManager } from "../../src/core/ipc_manager.js";
import type {
    IpcCallbacks,
    ScraperSessionConfig,
    ScraperSessionResult,
} from "../../src/core/ipc_manager.js";
import { DockerScraperAdapter } from "../../src/scraper/docker_adapter.js";
import type {
    DockerAdapterConfig,
    DockerAdapterDeps,
} from "../../src/scraper/docker_adapter.js";
import { createDockerAdapter } from "../../src/scraper/index.js";
import type { CredentialManager } from "../../src/credentials/manager.js";
import type { AuditFunction } from "../../src/core/audit.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NODE_PATH = process.execPath;

function makeCallbacks(overrides: Partial<IpcCallbacks> = {}): IpcCallbacks & {
    posts: NormalizedPost[];
    crashes: { exitCode: number | null; signal: string | null }[];
    doneStats: { postsScraped: number; errorsEncountered: number; durationMs: number }[];
} {
    const posts: NormalizedPost[] = [];
    const crashes: { exitCode: number | null; signal: string | null }[] = [];
    const doneStats: { postsScraped: number; errorsEncountered: number; durationMs: number }[] = [];

    const cbs: IpcCallbacks = {
        onPost: (post) => { posts.push(post); },
        onError: () => {},
        onDone: (stats) => { doneStats.push(stats); },
        onCrash: (exitCode, signal) => { crashes.push({ exitCode, signal }); },
        onHeartbeatTimeout: () => {},
        onLineDropped: () => {},
        ...overrides,
    };

    return Object.assign(cbs, { posts, crashes, doneStats });
}

/** Minimal mock CredentialManager */
function mockCM(
    twitterStatus: "active" | "expired" | "not_configured" = "active",
    proxyValue?: string,
): CredentialManager {
    return {
        getStatus: vi.fn().mockImplementation((id: string) => {
            if (id === "twitter_session") return twitterStatus;
            if (id === "proxy") return proxyValue ? "active" : "not_configured";
            return "not_configured";
        }),
        getForIPC: vi.fn().mockImplementation((id: string) => {
            if (id === "twitter_session") {
                if (twitterStatus !== "active") throw new Error("Credential not found");
                return JSON.stringify([
                    { name: "auth_token", value: "abc", domain: ".twitter.com", path: "/" },
                    { name: "ct0", value: "xyz", domain: ".twitter.com", path: "/" },
                ]);
            }
            if (id === "proxy") {
                if (!proxyValue) throw new Error("Credential 'proxy' not found");
                return proxyValue;
            }
            throw new Error(`Credential '${id}' not found`);
        }),
        markExpired: vi.fn().mockResolvedValue(undefined),
    } as unknown as CredentialManager;
}

/** Default DockerAdapterConfig for tests */
const DEFAULT_CONFIG: DockerAdapterConfig = {
    image: "openalter-scraper:latest",
    network: "scraper-net",
    containerNamePrefix: "openalter-scraper",
    sessionTimeoutMs: 30000,
    heartbeatTimeoutMs: 5000,
};

/** Mock IpcManager that records startSession calls */
function mockIpcManager(ipcResult?: Partial<ScraperSessionResult>) {
    const result: ScraperSessionResult = {
        status: "completed",
        exitCode: 0,
        signal: null,
        postsReceived: 0,
        errorsReceived: 0,
        linesDropped: 0,
        ...ipcResult,
    };

    const sendCommandFn = vi.fn();
    const startSessionFn = vi.fn().mockReturnValue({
        result: Promise.resolve(result),
        sendCommand: sendCommandFn,
    });

    return {
        ipcManager: { startSession: startSessionFn, runSession: vi.fn() } as unknown as IpcManager,
        startSessionFn,
        sendCommandFn,
    };
}

/** Mock audit logger */
function mockAudit(): AuditFunction & { calls: unknown[] } {
    const calls: unknown[] = [];
    const fn = vi.fn().mockImplementation((entry) => calls.push(entry)) as unknown as AuditFunction & { calls: unknown[] };
    fn.calls = calls;
    return fn;
}

// ===========================================================================
// DockerScraperAdapter — docker command assembly
// ===========================================================================

describe("Shell 14 M2 — DockerScraperAdapter", () => {
    it("Test #1: scrape() calls startSession with correct docker run args", async () => {
        const cm = mockCM("active");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        await adapter.scrape();

        expect(startSessionFn).toHaveBeenCalledTimes(1);
        const [config] = startSessionFn.mock.calls[0] as [ScraperSessionConfig, IpcCallbacks];
        expect(config.command).toBe("docker");
        expect(config.args).toContain("run");
        expect(config.args).toContain("--rm");
        expect(config.args).toContain("--interactive");
        expect(config.args).toContain("--network");
        expect(config.args).toContain("scraper-net");
        expect(config.args).toContain("openalter-scraper:latest");
        // [SI-27] env must be empty base
        expect(config.env).toEqual({});
    });

    it("Test #2: twitter_session delivered via stdin credentials", async () => {
        const cm = mockCM("active");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        await adapter.scrape();

        const [config] = startSessionFn.mock.calls[0] as [ScraperSessionConfig, IpcCallbacks];
        expect(config.credentials).toBeDefined();
        // Shell 14 IPC bridge: payload is NDJSON with two commands.
        const lines = config.credentials!.split("\n").filter((l) => l.length);
        expect(lines).toHaveLength(2);
        const inject = JSON.parse(lines[0]);
        const scrape = JSON.parse(lines[1]);
        expect(inject.cmd).toBe("inject_credentials");
        expect(inject.platform).toBe("twitter");
        expect(Array.isArray(inject.cookies)).toBe(true);
        expect(inject.cookies.length).toBeGreaterThan(0);
        expect(inject.fingerprint.user_agent).toMatch(/Chrome/);
        expect(scrape.cmd).toBe("scrape_feed");
        expect(scrape.targets).toEqual([{ type: "home_feed" }]);
    });

    it("Test #3: proxy env vars set in docker args when proxy configured", async () => {
        const cm = mockCM("active", "http://proxy.example.com:8080");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        await adapter.scrape();

        const [config] = startSessionFn.mock.calls[0] as [ScraperSessionConfig, IpcCallbacks];
        // -e HTTP_PROXY=... should be in args
        const eIndex = config.args.indexOf("-e");
        expect(eIndex).toBeGreaterThan(-1);
        expect(config.args[eIndex + 1]).toContain("HTTP_PROXY=");
        expect(config.args[eIndex + 1]).toContain("http://proxy.example.com:8080");
    });

    it("Test #4: expired twitter_session → no container spawned, empty result", async () => {
        const cm = mockCM("expired");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        const result = await adapter.scrape();

        expect(startSessionFn).not.toHaveBeenCalled();
        expect(result.posts).toHaveLength(0);
        expect(adapter.getLastSessionResult()?.status).toBe("credential_error");
        expect(adapter.getSessionStatus()).toBe("error");
    });

    it("Test #5: missing twitter_session (not_configured) → no container", async () => {
        const cm = mockCM("not_configured");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        const result = await adapter.scrape();

        expect(startSessionFn).not.toHaveBeenCalled();
        expect(result.posts).toHaveLength(0);
    });

    it("Test #9: container name includes timestamp suffix [SI-29]", async () => {
        const cm = mockCM("active");
        const { ipcManager, startSessionFn } = mockIpcManager();
        const audit = mockAudit();

        const before = Date.now();
        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        await adapter.scrape();
        const after = Date.now();

        const [config] = startSessionFn.mock.calls[0] as [ScraperSessionConfig, IpcCallbacks];
        const nameArg = config.args[config.args.indexOf("--name") + 1];
        expect(nameArg).toMatch(/^openalter-scraper-\d+$/);

        // Verify timestamp is reasonable
        const timestamp = parseInt(nameArg.replace("openalter-scraper-", ""));
        expect(timestamp).toBeGreaterThanOrEqual(before);
        expect(timestamp).toBeLessThanOrEqual(after);
    });

    it("Test #11: onCredentialExpired → markExpired called", async () => {
        const cm = mockCM("active");
        const startSessionFn = vi.fn().mockImplementation(
            (_config: ScraperSessionConfig, callbacks: IpcCallbacks) => {
                // Simulate credential_expired during session
                setTimeout(() => {
                    void callbacks.onCredentialExpired?.("twitter_session");
                }, 0);
                return {
                    result: Promise.resolve({
                        status: "completed" as const,
                        exitCode: 0,
                        signal: null,
                        postsReceived: 0,
                        errorsReceived: 0,
                        linesDropped: 0,
                    }),
                    sendCommand: vi.fn(),
                };
            },
        );
        const ipcManager = { startSession: startSessionFn } as unknown as IpcManager;
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        await adapter.scrape();
        // Give async callback time to fire
        await new Promise((r) => setTimeout(r, 50));

        expect(cm.markExpired).toHaveBeenCalledWith("twitter_session");
    });

    it("Test #4b: scrape() returns ScraperResult with correct metadata", async () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager({ postsReceived: 5 });
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        const result = await adapter.scrape();

        expect(result.metadata.source).toMatch(/^docker:openalter-scraper-\d+$/);
        expect(result.metadata.scrapedAt).toBeDefined();
        expect(result.metadata.rawCount).toBe(5);
    });

    it("Test #4c: getSendCommand() returns undefined when no session active", () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        expect(adapter.getSendCommand()).toBeUndefined();
    });

    it("Test #4d: getSessionStatus() is idle initially", () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        expect(adapter.getSessionStatus()).toBe("idle");
    });
});

// ===========================================================================
// DockerScraperAdapter — healthCheck
// ===========================================================================

describe("Shell 14 M2 — DockerScraperAdapter healthCheck", () => {
    it("Test #6: healthCheck returns ok=false when docker not available", async () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(
            { ...DEFAULT_CONFIG, image: "nonexistent:v999" },
            { credentialManager: cm, ipcManager, auditLogger: audit },
        );

        // healthCheck runs real `docker` command — if docker is not installed,
        // this will return ok=false. If docker IS installed, the image won't exist.
        const result = await adapter.healthCheck();

        // Either docker not installed OR image not found — both are ok=false
        if (result.ok) {
            // Docker IS installed and image exists — unlikely in test env
            expect(result.message).toContain("nonexistent:v999");
        } else {
            expect(result.ok).toBe(false);
            expect(result.message).toBeTruthy();
        }
    });

    it("Test #8: healthCheck never throws", async () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager();
        const audit = mockAudit();

        const adapter = new DockerScraperAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        // Should never throw regardless of Docker availability
        const result = await adapter.healthCheck();
        expect(typeof result.ok).toBe("boolean");
        expect(typeof result.message).toBe("string");
    });
});

// ===========================================================================
// IpcManager.startSession() — stdin lifecycle
// ===========================================================================

describe("Shell 14 M2 — IpcManager.startSession()", () => {
    it("Test #12: startSession keeps stdin open after credentials", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        // Script that reads stdin, waits, then sends done
        const script = `
            let data = '';
            process.stdin.on('data', (chunk) => { data += chunk.toString(); });
            // Wait a bit then check stdin was received
            setTimeout(() => {
                const msg = {type:"data",post:{id:"p1",platform:"twitter",author:{handle:"@test",displayName:"T"},content:{text:"stdin received: " + data.trim()},timestamps:{created:"2026-01-01T00:00:00Z",scraped:"2026-01-01T00:01:00Z"},raw_url:"https://x.com/test/1"}};
                process.stdout.write(JSON.stringify(msg)+"\\n");
                process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:1,errorsEncountered:0,durationMs:100}})+"\\n");
                process.exit(0);
            }, 200);
        `;

        const handle = ipc.startSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                credentials: '{"test":"creds"}',
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        // sendCommand should be a function
        expect(typeof handle.sendCommand).toBe("function");

        const result = await handle.result;
        expect(result.status).toBe("completed");
        expect(cbs.posts).toHaveLength(1);
        // Verify credentials were received via stdin
        expect(cbs.posts[0].content.text).toContain("test");
        expect(cbs.posts[0].content.text).toContain("creds");
    });

    it("Test #13: sendCommand writes to stdin during active session", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        // Script: reads ALL stdin, reports last line received
        const script = `
            let lines = [];
            const rl = require('readline').createInterface({ input: process.stdin });
            rl.on('line', (line) => { lines.push(line); });
            // After a delay, emit what we received and done
            setTimeout(() => {
                const msg = {type:"data",post:{id:"p1",platform:"twitter",author:{handle:"@test",displayName:"T"},content:{text:"lines:" + lines.length},timestamps:{created:"2026-01-01T00:00:00Z",scraped:"2026-01-01T00:01:00Z"},raw_url:"https://x.com/test/1"}};
                process.stdout.write(JSON.stringify(msg)+"\\n");
                process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:1,errorsEncountered:0,durationMs:100}})+"\\n");
                process.exit(0);
            }, 300);
        `;

        const handle = ipc.startSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                credentials: '{"creds":true}',
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        // Send extra commands after credentials
        handle.sendCommand('{"cmd":"scrape_comments","post_id":"123"}\n');
        handle.sendCommand('{"cmd":"post_comment","text":"hello"}\n');

        const result = await handle.result;
        expect(result.status).toBe("completed");
        expect(cbs.posts).toHaveLength(1);
        // Should have received 3 lines: credentials + 2 commands
        expect(cbs.posts[0].content.text).toBe("lines:3");
    });

    it("Test #14: stdin closed after session completes (onDone)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        const script = `
            process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:0,errorsEncountered:0,durationMs:50}})+"\\n");
            process.exit(0);
        `;

        const handle = ipc.startSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        const result = await handle.result;
        expect(result.status).toBe("completed");

        // After session ends, sendCommand should be a no-op (won't throw)
        expect(() => handle.sendCommand("should not crash\n")).not.toThrow();
    });

    it("Test #15: runSession still calls stdin.end immediately (backward compat)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        // Script that reads stdin, reports what it got, then exits
        // If stdin.end() is called immediately, stdin will close and the script gets EOF
        const script = `
            let data = '';
            process.stdin.on('data', (chunk) => { data += chunk.toString(); });
            process.stdin.on('end', () => {
                const msg = {type:"data",post:{id:"p1",platform:"twitter",author:{handle:"@test",displayName:"T"},content:{text:"got:" + data.trim()},timestamps:{created:"2026-01-01T00:00:00Z",scraped:"2026-01-01T00:01:00Z"},raw_url:"https://x.com/test/1"}};
                process.stdout.write(JSON.stringify(msg)+"\\n");
                process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:1,errorsEncountered:0,durationMs:10}})+"\\n");
                process.exit(0);
            });
        `;

        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                credentials: '{"old":"style"}',
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        // runSession should work — stdin.end() triggers 'end' event
        expect(result.status).toBe("completed");
        expect(cbs.posts).toHaveLength(1);
        expect(cbs.posts[0].content.text).toContain("old");
    });

    it("Test #12b: startSession returns immediately (synchronous)", () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        // Just verify startSession returns synchronously (not a Promise)
        const handle = ipc.startSession(
            {
                command: NODE_PATH,
                args: ["-e", "setTimeout(() => process.exit(0), 500)"],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        // Should return immediately — result is a Promise, not awaited
        expect(handle).toBeDefined();
        expect(handle.result).toBeInstanceOf(Promise);
        expect(typeof handle.sendCommand).toBe("function");

        // Wait for cleanup
        return handle.result;
    });

    it("Test #12c: startSession handles spawn failure gracefully", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        const handle = ipc.startSession(
            {
                command: "/nonexistent/binary/that/does/not/exist",
                args: [],
                heartbeatTimeoutMs: 2_000,
            },
            cbs,
        );

        const result = await handle.result;
        expect(result.status).toBe("crashed");
        // sendCommand should be a no-op
        expect(() => handle.sendCommand("test\n")).not.toThrow();
    });
});

// ===========================================================================
// createDockerAdapter factory
// ===========================================================================

describe("Shell 14 M2 — createDockerAdapter", () => {
    it("Test #16: creates DockerScraperAdapter with correct name", () => {
        const cm = mockCM("active");
        const { ipcManager } = mockIpcManager();
        const audit = mockAudit();

        const adapter = createDockerAdapter(DEFAULT_CONFIG, {
            credentialManager: cm,
            ipcManager,
            auditLogger: audit,
        });

        expect(adapter).toBeInstanceOf(DockerScraperAdapter);
        expect(adapter.name).toBe("docker");
    });
});
