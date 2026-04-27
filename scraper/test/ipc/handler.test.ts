// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * IPC Handler — Functional tests
 *
 * Tests stdin parsing, stdout emission, heartbeat, 1MB safety, cleanup.
 * Uses injectable streams for deterministic testing.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PassThrough } from "node:stream";
import { IpcHandler } from "../../src/ipc/handler.js";

function createTestHandler() {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const handler = new IpcHandler({ stdin, stdout });
    const lines: string[] = [];

    // Capture stdout lines
    let buffer = "";
    stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const parts = buffer.split("\n");
        // Last element is incomplete line or empty
        buffer = parts.pop() ?? "";
        lines.push(...parts);
    });

    return { handler, stdin, stdout, lines };
}

function writeLine(stdin: PassThrough, data: unknown): void {
    stdin.write(JSON.stringify(data) + "\n");
}

describe("IpcHandler", () => {
    // ── Test 1: Parse valid inject_credentials command ──
    it("parses valid inject_credentials command", async () => {
        const { handler, stdin } = createTestHandler();
        const received: unknown[] = [];

        handler.onCommand((cmd) => {
            received.push(cmd);
        });

        writeLine(stdin, {
            cmd: "inject_credentials",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
            platform: "twitter",
            cookies: [{ name: "ct0", value: "abc", domain: ".twitter.com", path: "/" }],
            fingerprint: {
                user_agent: "Mozilla/5.0",
                viewport: { width: 1920, height: 1080 },
            },
        });

        // Let readline process
        await new Promise((r) => setTimeout(r, 50));

        expect(received).toHaveLength(1);
        expect((received[0] as any).cmd).toBe("inject_credentials");

        handler.destroy();
    });

    // ── Test 2: Parse valid scrape_feed command ──
    it("parses valid scrape_feed command", async () => {
        const { handler, stdin } = createTestHandler();
        const received: unknown[] = [];

        handler.onCommand((cmd) => {
            received.push(cmd);
        });

        writeLine(stdin, {
            cmd: "scrape_feed",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
            platform: "twitter",
            targets: [{ type: "home_feed" }],
            max_posts: 50,
        });

        await new Promise((r) => setTimeout(r, 50));

        expect(received).toHaveLength(1);
        expect((received[0] as any).cmd).toBe("scrape_feed");

        handler.destroy();
    });

    // ── Test 3: Reject invalid JSON ──
    it("rejects invalid JSON without crashing", async () => {
        const { handler, stdin, lines } = createTestHandler();
        const errors: Array<{ code: string; message: string }> = [];

        handler.onCommand(
            () => { /* should not be called */ },
            (code, message) => { errors.push({ code, message }); },
        );

        stdin.write("this is not json\n");

        await new Promise((r) => setTimeout(r, 50));

        expect(errors).toHaveLength(1);
        expect(errors[0]!.code).toBe("INVALID_COMMAND");
        expect(errors[0]!.message).toContain("Invalid JSON");

        // Error also sent to stdout
        expect(lines.length).toBeGreaterThanOrEqual(1);
        const errorMsg = JSON.parse(lines[0]!);
        expect(errorMsg.type).toBe("error");
        expect(errorMsg.code).toBe("INVALID_COMMAND");

        handler.destroy();
    });

    // ── Test 4: Reject valid JSON but invalid schema ──
    it("rejects valid JSON but invalid schema", async () => {
        const { handler, stdin, lines } = createTestHandler();
        const errors: Array<{ code: string; message: string }> = [];

        handler.onCommand(
            () => { /* should not be called */ },
            (code, message) => { errors.push({ code, message }); },
        );

        writeLine(stdin, { cmd: "unknown_command", data: 42 });

        await new Promise((r) => setTimeout(r, 50));

        expect(errors).toHaveLength(1);
        expect(errors[0]!.code).toBe("INVALID_COMMAND");
        expect(errors[0]!.message).toContain("Schema validation failed");

        handler.destroy();
    });

    // ── Test 5: Reject line > 1MB ──
    it("rejects line exceeding 1MB", async () => {
        const { handler, stdin, lines } = createTestHandler();
        const errors: Array<{ code: string; message: string }> = [];

        handler.onCommand(
            () => { /* should not be called */ },
            (code, message) => { errors.push({ code, message }); },
        );

        // Write a line > 1MB
        const bigLine = "x".repeat(1_048_577);
        stdin.write(bigLine + "\n");

        await new Promise((r) => setTimeout(r, 50));

        expect(errors).toHaveLength(1);
        expect(errors[0]!.code).toBe("INVALID_COMMAND");
        expect(errors[0]!.message).toContain("max size");

        handler.destroy();
    });

    // ── Test 6: send() writes valid JSON line to stdout ──
    it("send() writes valid JSON line to stdout", async () => {
        const { handler, lines } = createTestHandler();

        handler.send({
            type: "heartbeat",
            ts: "2026-04-06T12:00:00.000Z",
        });

        await new Promise((r) => setTimeout(r, 50));

        expect(lines).toHaveLength(1);
        const parsed = JSON.parse(lines[0]!);
        expect(parsed.type).toBe("heartbeat");
        expect(parsed.ts).toBe("2026-04-06T12:00:00.000Z");

        handler.destroy();
    });

    // ── Test 7: Heartbeat emits every 30s (fake timers) ──
    it("heartbeat emits every 30s", async () => {
        vi.useFakeTimers();

        const { handler, lines } = createTestHandler();

        handler.startHeartbeat();

        // Advance 65 seconds → expect at least 2 heartbeats
        vi.advanceTimersByTime(65_000);

        // Check we got at least 2 heartbeat lines
        const heartbeats = lines.filter((l) => {
            try {
                const p = JSON.parse(l);
                return p.type === "heartbeat";
            } catch {
                return false;
            }
        });

        expect(heartbeats.length).toBeGreaterThanOrEqual(2);

        handler.destroy();
        vi.useRealTimers();
    });

    // ── Test 8: destroy() stops heartbeat ──
    it("destroy() stops heartbeat emission", async () => {
        vi.useFakeTimers();

        const { handler, lines } = createTestHandler();

        handler.startHeartbeat();

        // Let one heartbeat fire
        vi.advanceTimersByTime(30_000);
        const countBefore = lines.length;

        // Destroy
        handler.destroy();

        // Advance more — should NOT produce more heartbeats
        vi.advanceTimersByTime(60_000);
        expect(lines.length).toBe(countBefore);

        vi.useRealTimers();
    });
});
