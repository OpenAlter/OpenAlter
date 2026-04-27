// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — IPC Handler
 *
 * Reads Core→Scraper commands from stdin (JSON Lines),
 * writes Scraper→Core messages to stdout (JSON Lines).
 *
 * Handles:
 * - stdin parsing with readline + Zod validation
 * - stdout emission as JSON Lines
 * - Max 1MB per line safety valve
 * - Heartbeat emission every 30s
 * - Graceful cleanup
 */

import * as readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import { CoreCommand, type ScraperMessage, ErrorMsg } from "./protocol.js";
import { ErrorCode } from "../types/errors.js";

const MAX_LINE_SIZE_BYTES = 1_048_576; // 1 MB
const HEARTBEAT_INTERVAL_MS = 30_000;

export interface IpcHandlerOptions {
    /** stdin stream (default: process.stdin). Override for testing. */
    stdin?: Readable;
    /** stdout stream (default: process.stdout). Override for testing. */
    stdout?: Writable;
}

export class IpcHandler {
    private readonly stdin: Readable;
    private readonly stdout: Writable;
    private rl: readline.Interface | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private commandCallback: ((cmd: CoreCommand) => void) | null = null;
    private errorCallback: ((code: string, message: string) => void) | null = null;
    private destroyed = false;

    constructor(options?: IpcHandlerOptions) {
        this.stdin = options?.stdin ?? process.stdin;
        this.stdout = options?.stdout ?? process.stdout;
    }

    /**
     * Register callback for valid CoreCommand messages from stdin.
     * Also starts listening on stdin via readline.
     */
    onCommand(
        callback: (cmd: CoreCommand) => void,
        onError?: (code: string, message: string) => void,
    ): void {
        this.commandCallback = callback;
        this.errorCallback = onError ?? null;

        this.rl = readline.createInterface({
            input: this.stdin,
            crlfDelay: Infinity,
        });

        this.rl.on("line", (line: string) => {
            this.handleLine(line);
        });
    }

    /**
     * Write a ScraperMessage to stdout as a JSON Line.
     */
    send(msg: ScraperMessage): void {
        if (this.destroyed) return;
        const json = JSON.stringify(msg);
        this.stdout.write(json + "\n");
    }

    /**
     * Start emitting heartbeat messages every 30s.
     */
    startHeartbeat(): void {
        if (this.heartbeatTimer) return;
        this.heartbeatTimer = setInterval(() => {
            if (this.destroyed) return;
            this.send({
                type: "heartbeat",
                ts: new Date().toISOString(),
            });
        }, HEARTBEAT_INTERVAL_MS);
    }

    /**
     * Stop heartbeat emission.
     */
    stopHeartbeat(): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    /**
     * Cleanup: stop heartbeat, close readline.
     */
    destroy(): void {
        this.destroyed = true;
        this.stopHeartbeat();
        if (this.rl) {
            this.rl.close();
            this.rl = null;
        }
    }

    // ─── Private ────────────────────────────────────────────────────────

    private handleLine(line: string): void {
        // Max 1MB safety valve
        if (Buffer.byteLength(line, "utf-8") > MAX_LINE_SIZE_BYTES) {
            this.emitError(
                ErrorCode.INVALID_COMMAND,
                `Line exceeds max size (${MAX_LINE_SIZE_BYTES} bytes)`,
            );
            return;
        }

        // JSON parse
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch {
            this.emitError(
                ErrorCode.INVALID_COMMAND,
                "Invalid JSON on stdin",
            );
            return;
        }

        // Zod validate
        const result = CoreCommand.safeParse(parsed);
        if (!result.success) {
            this.emitError(
                ErrorCode.INVALID_COMMAND,
                `Schema validation failed: ${result.error.message}`,
            );
            return;
        }

        // Dispatch
        if (this.commandCallback) {
            this.commandCallback(result.data);
        }
    }

    private emitError(code: string, message: string): void {
        // Notify error callback (for internal handling)
        if (this.errorCallback) {
            this.errorCallback(code, message);
        }
        // Also send error IPC message to Core
        this.send({ type: "error", code, message });
    }
}
