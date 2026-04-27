// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { spawn, type ChildProcess } from "node:child_process";
import * as readline from "node:readline";

import { IpcScraperMessage } from "../schemas/ipc_messages.js";
import type { IpcCommentsDataMessage, IpcWriteResultMessage } from "../schemas/ipc_messages.js";
import { sanitizePost } from "./sanitizer.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Callback handlers for IPC events */
export interface IpcCallbacks {
    onPost: (post: NormalizedPost) => void | Promise<void>;
    onError: (code: string, message: string) => void | Promise<void>;
    onDone: (stats: {
        postsScraped: number;
        errorsEncountered: number;
        durationMs: number;
    }) => void | Promise<void>;
    onCrash: (
        exitCode: number | null,
        signal: string | null,
    ) => void | Promise<void>;
    onHeartbeatTimeout: () => void | Promise<void>;
    onLineDropped: (
        reason: string,
        rawLine: string,
    ) => void | Promise<void>;
    onCredentialExpired?: (credentialId: string) => void | Promise<void>;
    onCommentsData?: (
        postId: string,
        comments: IpcCommentsDataMessage['comments'],
    ) => void | Promise<void>;
    onWriteResult?: (result: IpcWriteResultMessage) => void | Promise<void>;
}

/** Configuration for a scraper session */
export interface ScraperSessionConfig {
    command: string;
    args: string[];
    credentials?: string;
    heartbeatTimeoutMs?: number; // default 60_000
    maxLineSizeBytes?: number; // default 1_048_576 (1 MB)
    env?: Record<string, string>; // default: {} (empty)
}

/** Result of a scraper session */
export interface ScraperSessionResult {
    status: "completed" | "crashed" | "timeout" | "killed";
    exitCode: number | null;
    signal: string | null;
    postsReceived: number;
    errorsReceived: number;
    linesDropped: number;
}

/**
 * Handle returned by startSession(). Provides:
 * - result: Promise that resolves when session ends
 * - sendCommand: write to child stdin during active session
 *
 * Shell 14: Used by DockerScraperAdapter for engagement commands
 * (scrape_comments, post_comment) during live session.
 */
export interface SessionHandle {
    /** Resolves when session ends (done, crash, timeout). */
    result: Promise<ScraperSessionResult>;
    /**
     * Send a command to the scraper container via stdin.
     * No-op if session has ended (stdin closed).
     */
    sendCommand: (data: string) => void;
}

// ---------------------------------------------------------------------------
// IpcManager
// ---------------------------------------------------------------------------

export class IpcManager {
    private readonly defaults = {
        heartbeatTimeoutMs: 60_000,
        maxLineSizeBytes: 1_048_576, // 1 MB
    };

    /**
     * Run a scraper session as a child process.
     *
     * Spawns the process, sends credentials via stdin (if provided),
     * reads JSON Lines from stdout, validates and sanitizes each message,
     * monitors heartbeat, and detects crash/hang.
     */
    async runSession(
        config: ScraperSessionConfig,
        callbacks: IpcCallbacks,
    ): Promise<ScraperSessionResult> {
        const heartbeatTimeout =
            config.heartbeatTimeoutMs ?? this.defaults.heartbeatTimeoutMs;
        const maxLineSize =
            config.maxLineSizeBytes ?? this.defaults.maxLineSizeBytes;

        // --- 3a) Spawn child process ---
        let child: ChildProcess;
        try {
            child = spawn(config.command, config.args, {
                stdio: ["pipe", "pipe", "pipe"],
                env: config.env ?? {},
            });
        } catch (err) {
            // spawn() can throw synchronously for invalid commands
            return {
                status: "crashed",
                exitCode: null,
                signal: null,
                postsReceived: 0,
                errorsReceived: 0,
                linesDropped: 0,
            };
        }

        // --- 3b) Send credentials via stdin (§8.1) ---
        if (config.credentials && child.stdin) {
            child.stdin.write(config.credentials + "\n");
            child.stdin.end();
        } else if (child.stdin) {
            child.stdin.end();
        }

        // --- 3f) Exit promise ---
        // Also resolves on spawn error (e.g., command not found) — the "exit"
        // event may never fire in that case.
        const exitPromise = new Promise<{
            code: number | null;
            signal: string | null;
        }>((resolve) => {
            child.on("exit", (code, signal) => {
                resolve({ code, signal });
            });
            child.on("error", () => {
                resolve({ code: null, signal: null });
            });
        });

        // Handle case where spawn fails (command not found)
        // In this case stdout may be null
        if (!child.stdout) {
            const { code: exitCode, signal } = await exitPromise;
            await callbacks.onCrash(exitCode, signal);
            return {
                status: "crashed",
                exitCode,
                signal,
                postsReceived: 0,
                errorsReceived: 0,
                linesDropped: 0,
            };
        }

        // --- 5) Stderr handling ---
        let stderrOutput = "";
        if (child.stderr) {
            child.stderr.on("data", (chunk: Buffer) => {
                stderrOutput += chunk.toString("utf-8");
                if (stderrOutput.length > 102_400) {
                    stderrOutput = stderrOutput.slice(-102_400);
                }
            });
        }

        // --- 3c) Setup readline for stdout ---
        const rl = readline.createInterface({
            input: child.stdout,
            crlfDelay: Infinity,
        });

        // --- 3d) Setup heartbeat timer ---
        let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
        let receivedDone = false;
        let timedOut = false;

        const resetHeartbeat = (): void => {
            if (heartbeatTimer) clearTimeout(heartbeatTimer);
            heartbeatTimer = setTimeout(() => {
                timedOut = true;
                void (async () => {
                    try {
                        await callbacks.onHeartbeatTimeout();
                    } catch {
                        // callback error — continue with kill
                    }
                    if (child.exitCode === null && !child.killed) {
                        child.kill("SIGTERM");
                        setTimeout(() => {
                            if (child.exitCode === null && !child.killed) {
                                child.kill("SIGKILL");
                            }
                        }, 5_000);
                    }
                })();
            }, heartbeatTimeout);
        };

        resetHeartbeat(); // Start initial timer

        // --- 3e) Process lines ---
        let postsReceived = 0;
        let errorsReceived = 0;
        let linesDropped = 0;

        for await (const line of rl) {
            resetHeartbeat(); // Any activity = reset timer

            // Size check (§8.5)
            if (Buffer.byteLength(line, "utf-8") > maxLineSize) {
                linesDropped++;
                try {
                    await callbacks.onLineDropped(
                        `Line exceeds max size (${maxLineSize} bytes)`,
                        line.substring(0, 200) + "...",
                    );
                } catch {
                    // callback error — continue
                }
                continue;
            }

            // JSON parse
            let parsed: unknown;
            try {
                parsed = JSON.parse(line);
            } catch {
                linesDropped++;
                try {
                    await callbacks.onLineDropped(
                        "Invalid JSON",
                        line.substring(0, 200),
                    );
                } catch {
                    // callback error — continue
                }
                continue;
            }

            // Zod validate
            const result = IpcScraperMessage.safeParse(parsed);
            if (!result.success) {
                linesDropped++;
                try {
                    await callbacks.onLineDropped(
                        `Schema validation failed: ${result.error.message}`,
                        line.substring(0, 200),
                    );
                } catch {
                    // callback error — continue
                }
                continue;
            }

            // Dispatch by type
            const msg = result.data;
            switch (msg.type) {
                case "data": {
                    const sanitizedPost = sanitizePost(msg.post);
                    postsReceived++;
                    try {
                        await callbacks.onPost(sanitizedPost);
                    } catch {
                        // callback error — post is still counted, continue
                    }
                    break;
                }
                case "error":
                    errorsReceived++;
                    try {
                        await callbacks.onError(msg.code, msg.message);
                    } catch {
                        // callback error — continue
                    }
                    break;
                case "heartbeat":
                    // Timer already reset above — nothing else to do
                    break;
                case "done":
                    receivedDone = true;
                    try {
                        await callbacks.onDone(msg.stats);
                    } catch {
                        // callback error — continue
                    }
                    break;
                case "credential_expired":
                    try {
                        await callbacks.onCredentialExpired?.(msg.credential_id);
                    } catch {
                        // callback error — continue
                    }
                    break;
                case "comments_data":
                    try {
                        await callbacks.onCommentsData?.(msg.post_id, msg.comments);
                    } catch {
                        // callback error — continue
                    }
                    break;
                case "write_result":
                    try {
                        await callbacks.onWriteResult?.(msg);
                    } catch {
                        // callback error — continue
                    }
                    break;
            }
        }

        // --- 3f) Wait for process exit ---
        const { code: exitCode, signal } = await exitPromise;

        // Cleanup
        if (heartbeatTimer) clearTimeout(heartbeatTimer);

        // --- Crash detection ---
        if (!receivedDone && !timedOut) {
            try {
                await callbacks.onCrash(exitCode, signal);
            } catch {
                // callback error — continue
            }
        }

        // --- 3g) Build result ---
        let status: ScraperSessionResult["status"];

        if (timedOut) {
            status = "timeout";
        } else if (receivedDone && exitCode === 0) {
            status = "completed";
        } else if (exitCode === 137 || exitCode === 143) {
            status = "killed"; // OOM killer or SIGTERM
        } else if (!receivedDone) {
            status = "crashed"; // stdout closed without done
        } else {
            status = "crashed"; // done received but non-zero exit
        }

        return {
            status,
            exitCode,
            signal,
            postsReceived,
            errorsReceived,
            linesDropped,
        };
    }

    // -----------------------------------------------------------------------
    // startSession() — Shell 14: keeps stdin OPEN for sendCommand
    // -----------------------------------------------------------------------

    /**
     * Start a scraper session and return a SessionHandle immediately.
     *
     * Unlike runSession(), startSession() keeps stdin OPEN after credentials
     * are sent — required for sendCommand (scrape_comments, post_comment).
     * stdin is closed when session ends (onDone, crash, timeout).
     *
     * NOT async — spawns process synchronously, returns handle immediately.
     * Session runs in background, result available via handle.result Promise.
     *
     * Use this method for DockerScraperAdapter (Shell 14).
     * Use runSession() for FileAdapter/StdinAdapter (unchanged behavior).
     */
    startSession(
        config: ScraperSessionConfig,
        callbacks: IpcCallbacks,
    ): SessionHandle {
        const heartbeatTimeout =
            config.heartbeatTimeoutMs ?? this.defaults.heartbeatTimeoutMs;
        const maxLineSize =
            config.maxLineSizeBytes ?? this.defaults.maxLineSizeBytes;

        // --- Spawn child process ---
        let child: ChildProcess;
        try {
            child = spawn(config.command, config.args, {
                stdio: ["pipe", "pipe", "pipe"],
                env: config.env ?? {},
            });
        } catch {
            // spawn() can throw synchronously for invalid commands
            const failResult: ScraperSessionResult = {
                status: "crashed",
                exitCode: null,
                signal: null,
                postsReceived: 0,
                errorsReceived: 0,
                linesDropped: 0,
            };
            return {
                result: Promise.resolve(failResult),
                sendCommand: () => { /* no-op: spawn failed */ },
            };
        }

        // --- Send credentials via stdin — DO NOT call stdin.end() ---
        if (config.credentials && child.stdin) {
            child.stdin.write(config.credentials + "\n");
            // stdin stays OPEN for sendCommand during session
        }

        // --- sendCommand closure ---
        let stdinOpen = true;
        const sendCommand = (data: string): void => {
            if (stdinOpen && child.stdin && !child.stdin.destroyed) {
                child.stdin.write(data);
            }
        };

        // --- Cleanup helper: close stdin once ---
        const closeStdin = (): void => {
            if (stdinOpen) {
                stdinOpen = false;
                if (child.stdin && !child.stdin.destroyed) {
                    child.stdin.end();
                }
            }
        };

        // --- Build result Promise ---
        const result = new Promise<ScraperSessionResult>((resolve) => {
            // Exit promise
            const exitPromise = new Promise<{
                code: number | null;
                signal: string | null;
            }>((resolveExit) => {
                child.on("exit", (code, signal) => {
                    resolveExit({ code, signal });
                });
                child.on("error", () => {
                    resolveExit({ code: null, signal: null });
                });
            });

            // Handle case where spawn fails (command not found — stdout may be null)
            if (!child.stdout) {
                void exitPromise.then(async ({ code: exitCode, signal }) => {
                    closeStdin();
                    try {
                        await callbacks.onCrash(exitCode, signal);
                    } catch { /* callback error */ }
                    resolve({
                        status: "crashed",
                        exitCode,
                        signal,
                        postsReceived: 0,
                        errorsReceived: 0,
                        linesDropped: 0,
                    });
                });
                return;
            }

            // Stderr handling
            let stderrOutput = "";
            if (child.stderr) {
                child.stderr.on("data", (chunk: Buffer) => {
                    stderrOutput += chunk.toString("utf-8");
                    if (stderrOutput.length > 102_400) {
                        stderrOutput = stderrOutput.slice(-102_400);
                    }
                });
            }

            // Setup readline for stdout
            const rl = readline.createInterface({
                input: child.stdout,
                crlfDelay: Infinity,
            });

            // Heartbeat timer
            let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
            let receivedDone = false;
            let timedOut = false;

            const resetHeartbeat = (): void => {
                if (heartbeatTimer) clearTimeout(heartbeatTimer);
                heartbeatTimer = setTimeout(() => {
                    timedOut = true;
                    void (async () => {
                        try {
                            await callbacks.onHeartbeatTimeout();
                        } catch { /* callback error */ }
                        closeStdin();
                        if (child.exitCode === null && !child.killed) {
                            child.kill("SIGTERM");
                            setTimeout(() => {
                                if (child.exitCode === null && !child.killed) {
                                    child.kill("SIGKILL");
                                }
                            }, 5_000);
                        }
                    })();
                }, heartbeatTimeout);
            };

            resetHeartbeat();

            // Process lines
            let postsReceived = 0;
            let errorsReceived = 0;
            let linesDropped = 0;

            // Use async IIFE to process readline + await exit
            void (async () => {
                for await (const line of rl) {
                    resetHeartbeat();

                    // Size check
                    if (Buffer.byteLength(line, "utf-8") > maxLineSize) {
                        linesDropped++;
                        try {
                            await callbacks.onLineDropped(
                                `Line exceeds max size (${maxLineSize} bytes)`,
                                line.substring(0, 200) + "...",
                            );
                        } catch { /* callback error */ }
                        continue;
                    }

                    // JSON parse
                    let parsed: unknown;
                    try {
                        parsed = JSON.parse(line);
                    } catch {
                        linesDropped++;
                        try {
                            await callbacks.onLineDropped(
                                "Invalid JSON",
                                line.substring(0, 200),
                            );
                        } catch { /* callback error */ }
                        continue;
                    }

                    // Zod validate
                    const msgResult = IpcScraperMessage.safeParse(parsed);
                    if (!msgResult.success) {
                        linesDropped++;
                        try {
                            await callbacks.onLineDropped(
                                `Schema validation failed: ${msgResult.error.message}`,
                                line.substring(0, 200),
                            );
                        } catch { /* callback error */ }
                        continue;
                    }

                    // Dispatch by type
                    const msg = msgResult.data;
                    switch (msg.type) {
                        case "data": {
                            const sanitizedPost = sanitizePost(msg.post);
                            postsReceived++;
                            try {
                                await callbacks.onPost(sanitizedPost);
                            } catch { /* callback error */ }
                            break;
                        }
                        case "error":
                            errorsReceived++;
                            try {
                                await callbacks.onError(msg.code, msg.message);
                            } catch { /* callback error */ }
                            break;
                        case "heartbeat":
                            break;
                        case "done":
                            receivedDone = true;
                            try {
                                await callbacks.onDone(msg.stats);
                            } catch { /* callback error */ }
                            break;
                        case "credential_expired":
                            try {
                                await callbacks.onCredentialExpired?.(msg.credential_id);
                            } catch { /* callback error */ }
                            break;
                        case "comments_data":
                            try {
                                await callbacks.onCommentsData?.(msg.post_id, msg.comments);
                            } catch { /* callback error */ }
                            break;
                        case "write_result":
                            try {
                                await callbacks.onWriteResult?.(msg);
                            } catch { /* callback error */ }
                            break;
                    }
                }

                // Wait for process exit
                const { code: exitCode, signal } = await exitPromise;

                // Cleanup
                if (heartbeatTimer) clearTimeout(heartbeatTimer);
                closeStdin();

                // Crash detection
                if (!receivedDone && !timedOut) {
                    try {
                        await callbacks.onCrash(exitCode, signal);
                    } catch { /* callback error */ }
                }

                // Build result
                let status: ScraperSessionResult["status"];
                if (timedOut) {
                    status = "timeout";
                } else if (receivedDone && exitCode === 0) {
                    status = "completed";
                } else if (exitCode === 137 || exitCode === 143) {
                    status = "killed";
                } else if (!receivedDone) {
                    status = "crashed";
                } else {
                    status = "crashed";
                }

                resolve({
                    status,
                    exitCode,
                    signal,
                    postsReceived,
                    errorsReceived,
                    linesDropped,
                });
            })();
        });

        return { result, sendCommand };
    }
}

// ---------------------------------------------------------------------------
// Utility: force stop a child process
// ---------------------------------------------------------------------------

/**
 * Two-stage kill: SIGTERM first, then SIGKILL after 5s if still alive.
 */
export function killChild(child: ChildProcess): void {
    if (child.exitCode !== null || child.killed) return;
    child.kill("SIGTERM");
    setTimeout(() => {
        if (child.exitCode === null && !child.killed) {
            child.kill("SIGKILL");
        }
    }, 5_000);
}
