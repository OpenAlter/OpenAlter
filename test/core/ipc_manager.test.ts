// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from "vitest";
import * as path from "node:path";

import { IpcManager } from "../../src/core/ipc_manager.js";
import type {
    IpcCallbacks,
    ScraperSessionConfig,
} from "../../src/core/ipc_manager.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const NODE_PATH = process.execPath;

function fixtureConfig(
    scriptName: string,
    overrides: Partial<ScraperSessionConfig> = {},
): ScraperSessionConfig {
    return {
        command: NODE_PATH,
        args: [path.join(FIXTURES, scriptName)],
        heartbeatTimeoutMs: 5_000, // short for tests
        env: { PATH: process.env.PATH ?? "" },
        ...overrides,
    };
}

function makeCallbacks(overrides: Partial<IpcCallbacks> = {}) {
    const posts: NormalizedPost[] = [];
    const errors: { code: string; message: string }[] = [];
    const doneStats: { postsScraped: number; errorsEncountered: number; durationMs: number }[] = [];
    const crashes: { exitCode: number | null; signal: string | null }[] = [];
    const droppedLines: { reason: string; rawLine: string }[] = [];
    const tracker = { heartbeatTimeouts: 0 };

    const cbs: IpcCallbacks = {
        onPost: (post) => { posts.push(post); },
        onError: (code, message) => { errors.push({ code, message }); },
        onDone: (stats) => { doneStats.push(stats); },
        onCrash: (exitCode, signal) => { crashes.push({ exitCode, signal }); },
        onHeartbeatTimeout: () => { tracker.heartbeatTimeouts++; },
        onLineDropped: (reason, rawLine) => { droppedLines.push({ reason, rawLine }); },
        ...overrides,
    };

    return Object.assign(cbs, {
        posts,
        errors,
        doneStats,
        crashes,
        tracker,
        droppedLines,
    });
}


// ============================================================================
// Happy path
// ============================================================================
describe("IpcManager — happy path", () => {
    it("successful scraping cycle (2 posts, done, exit 0)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(result.exitCode).toBe(0);
        expect(result.postsReceived).toBe(2);
        expect(result.errorsReceived).toBe(0);
        expect(result.linesDropped).toBe(0);
        expect(cbs.posts).toHaveLength(2);
        expect(cbs.doneStats).toHaveLength(1);
        expect(cbs.crashes).toHaveLength(0);
    });

    it("posts are sanitized (tracking params removed)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(fixtureConfig("mock-scraper-ok.js"), cbs);

        // Post 2 in mock-scraper-ok has utm_source and fbclid
        const post2 = cbs.posts.find((p) => p.id === "post-2");
        expect(post2).toBeDefined();
        expect(post2!.raw_url).not.toContain("utm_source");
        expect(post2!.raw_url).not.toContain("fbclid");
        expect(post2!.raw_url).toBe("https://x.com/user2/status/2");
    });

    it("heartbeat resets timer (no timeout)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(cbs.tracker.heartbeatTimeouts).toBe(0);
    });

    it("done message delivers stats", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(fixtureConfig("mock-scraper-ok.js"), cbs);

        expect(cbs.doneStats[0]).toEqual({
            postsScraped: 2,
            errorsEncountered: 0,
            durationMs: 1500,
        });
    });

    it("exit code is 0 on success", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.exitCode).toBe(0);
    });
});

// ============================================================================
// Credential passing
// ============================================================================
describe("IpcManager — credential passing", () => {
    it("credentials delivered via stdin", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const testCreds = JSON.stringify({ session: "secret123" });

        await ipc.runSession(
            fixtureConfig("mock-scraper-credentials.js", {
                credentials: testCreds,
            }),
            cbs,
        );

        expect(cbs.posts).toHaveLength(1);
        expect(cbs.posts[0].content.text).toContain("received:");
        expect(cbs.posts[0].content.text).toContain("secret123");
    });

    it("session works without credentials", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.status).toBe("completed");
    });
});

// ============================================================================
// Crash detection (§8.3)
// ============================================================================
describe("IpcManager — crash detection", () => {
    it("crash without done → onCrash, status crashed", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-crash.js"),
            cbs,
        );

        expect(result.status).toBe("crashed");
        expect(result.exitCode).toBe(1);
        expect(cbs.crashes).toHaveLength(1);
        expect(cbs.posts).toHaveLength(1); // 1 post before crash
    });

    it("heartbeat timeout → killed, status timeout", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-hang.js", {
                heartbeatTimeoutMs: 500, // short for test
            }),
            cbs,
        );

        expect(result.status).toBe("timeout");
        expect(cbs.tracker.heartbeatTimeouts).toBeGreaterThan(0);
    }, 15_000); // increased timeout for kill delay
});

// ============================================================================
// Error handling
// ============================================================================
describe("IpcManager — error handling", () => {
    it("error message from scraper → onError", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(
            fixtureConfig("mock-scraper-invalid.js"),
            cbs,
        );

        expect(cbs.errors).toHaveLength(1);
        expect(cbs.errors[0].code).toBe("SCRAPE_FAIL");
        expect(cbs.errors[0].message).toBe("Failed to load page");
    });

    it("invalid JSON → onLineDropped with 'Invalid JSON'", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(
            fixtureConfig("mock-scraper-invalid.js"),
            cbs,
        );

        const jsonDrop = cbs.droppedLines.find((d) =>
            d.reason.includes("Invalid JSON"),
        );
        expect(jsonDrop).toBeDefined();
    });

    it("invalid schema → onLineDropped with 'Schema validation'", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(
            fixtureConfig("mock-scraper-invalid.js"),
            cbs,
        );

        const schemaDrop = cbs.droppedLines.find((d) =>
            d.reason.includes("Schema validation"),
        );
        expect(schemaDrop).toBeDefined();
    });

    it("oversized line → onLineDropped with 'max size'", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(
            fixtureConfig("mock-scraper-invalid.js", {
                maxLineSizeBytes: 1024, // small limit, oversized post is ~2KB
            }),
            cbs,
        );

        const sizeDrop = cbs.droppedLines.find((d) =>
            d.reason.includes("max size"),
        );
        expect(sizeDrop).toBeDefined();
    });

    it("mix of valid + invalid → correct counts", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-invalid.js", {
                maxLineSizeBytes: 1024,
            }),
            cbs,
        );

        expect(result.postsReceived).toBe(2); // 2 valid posts
        expect(result.errorsReceived).toBe(1); // 1 error message
        // 3 dropped: invalid JSON, invalid schema, oversized
        expect(result.linesDropped).toBe(3);
        expect(result.status).toBe("completed");
    });
});

// ============================================================================
// Exit code mapping (§8.4)
// ============================================================================
describe("IpcManager — exit codes", () => {
    it("exit 0 with done → completed", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(result.exitCode).toBe(0);
    });

    it("exit 1 without done → crashed", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-crash.js"),
            cbs,
        );

        expect(result.status).toBe("crashed");
        expect(result.exitCode).toBe(1);
    });

    it("exit 137 (simulated OOM) → killed", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        // Use inline script to exit with code 137
        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: ["-e", "process.exit(137)"],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        expect(result.status).toBe("killed");
        expect(result.exitCode).toBe(137);
    });
});

// ============================================================================
// Edge cases
// ============================================================================
describe("IpcManager — edge cases", () => {
    it("empty stdout (done only) → completed, postsReceived 0", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: [
                    "-e",
                    `process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:0,errorsEncountered:0,durationMs:50}})+"\\n");process.exit(0)`,
                ],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(result.postsReceived).toBe(0);
    });

    it("only heartbeats + done → completed, postsReceived 0", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const script = [
            `process.stdout.write(JSON.stringify({type:"heartbeat",ts:"2026-01-01T00:00:00Z"})+"\\n");`,
            `process.stdout.write(JSON.stringify({type:"heartbeat",ts:"2026-01-01T00:00:01Z"})+"\\n");`,
            `process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:0,errorsEncountered:0,durationMs:100}})+"\\n");`,
            `process.exit(0);`,
        ].join("");

        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(result.postsReceived).toBe(0);
    });

    it("callback error in onPost does not stop processing", async () => {
        const ipc = new IpcManager();
        let callCount = 0;
        const cbs = makeCallbacks({
            onPost: () => {
                callCount++;
                if (callCount === 1) throw new Error("callback boom");
            },
        });

        const result = await ipc.runSession(
            fixtureConfig("mock-scraper-ok.js"),
            cbs,
        );

        expect(result.postsReceived).toBe(2); // both counted
        expect(result.status).toBe("completed");
    });

    it("non-existent command → crashed", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        const result = await ipc.runSession(
            {
                command: "/nonexistent/binary/that/does/not/exist",
                args: [],
                heartbeatTimeoutMs: 2_000,
            },
            cbs,
        );

        expect(result.status).toBe("crashed");
    });
});

// ============================================================================
// SI-11 integration: sanitization
// ============================================================================
describe("SI-11: IPC sanitization integration", () => {
    it("post with tracking data is sanitized before reaching onPost", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();
        await ipc.runSession(fixtureConfig("mock-scraper-ok.js"), cbs);

        // Post 2 has utm_source and fbclid in raw_url
        const post2 = cbs.posts.find((p) => p.id === "post-2");
        expect(post2).toBeDefined();
        expect(post2!.raw_url).toBe("https://x.com/user2/status/2");
        expect(post2!.raw_url).not.toContain("utm_source");
        expect(post2!.raw_url).not.toContain("fbclid");
    });
});

// ============================================================================
// env isolation
// ============================================================================
describe("IpcManager — env isolation", () => {
    it("empty env by default (no process.env leakage)", async () => {
        const ipc = new IpcManager();
        const cbs = makeCallbacks();

        // This script checks if SOME_PARENT_VAR is accessible
        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: [
                    "-e",
                    `
                    const msg = {type:"data",post:{id:"env-1",platform:"twitter",author:{handle:"@env",displayName:"E"},content:{text:String(process.env.HOME || "EMPTY")},timestamps:{created:"2026-01-01T00:00:00Z",scraped:"2026-01-01T00:01:00Z"},raw_url:"https://x.com/env/1"}};
                    process.stdout.write(JSON.stringify(msg)+"\\n");
                    process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:1,errorsEncountered:0,durationMs:10}})+"\\n");
                    process.exit(0);
                    `,
                ],
                heartbeatTimeoutMs: 5_000,
                // env NOT specified → defaults to {}
            },
            cbs,
        );

        expect(result.status).toBe("completed");
        // With empty env, HOME should be undefined → "EMPTY"
        expect(cbs.posts[0].content.text).toBe("EMPTY");
    });
});
