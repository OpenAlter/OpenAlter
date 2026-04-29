// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 3 — Re-auth Flow Orchestrator
 *
 * Spawns a Docker container with headful browser and noVNC for
 * operator-assisted Twitter re-authentication.
 *
 * Flow:
 * 1. Audit: credential.reauth_started
 * 2. Spawn Docker container
 * 3. Wait for {"type":"ready"} on stdout within containerReadyTimeoutMs
 * 4. Wait for {"type":"cookies","value":"...","handle":"@user"} within timeoutMs
 * 5. credentialManager.set('twitter_session', cookies)
 * 6. Audit: credential.reauth_completed
 * 7. Kill container
 *
 * SI-20: Cookie values are NEVER logged.
 * SI-21: Re-auth container receives NO credentials — it CAPTURES new ones.
 *
 * @module credentials/reauth_flow
 */

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import * as readline from "node:readline";

import type { CredentialManager } from "./manager.js";
import type { AuditFunction } from "../core/audit.js";

// ============================================================
// TYPES
// ============================================================

export interface ReauthResult {
    success: boolean;
    handle?: string;
    error?: string;
}

export interface ReauthFlowOptions {
    credentialManager: CredentialManager;
    audit?: AuditFunction;
    /** Overall login timeout (ms). Default: 300_000 (5 min) */
    timeoutMs?: number;
    /** Time to wait for {"type":"ready"} (ms). Default: 30_000 */
    containerReadyTimeoutMs?: number;
    /** Docker image. Default: env OPENALTER_SCRAPER_IMAGE or 'openalter-scraper:latest' */
    dockerImage?: string;
    /** Docker network for the login container. Default: env OPENALTER_LOGIN_NETWORK or 'openalter-login-net' */
    dockerNetwork?: string;
    /** Host port to publish noVNC on (bound to 127.0.0.1). Default: 15900 */
    noVncPort?: number;
    /** Called once the container emits {"type":"ready"} — i.e. websockify is
     *  listening and the headful browser is at the Twitter login page. The
     *  cookies wait continues afterward. */
    onReady?: () => void;
    /** Override spawn for testing */
    spawnFn?: (
        command: string,
        args: string[],
        options: SpawnOptions,
    ) => ChildProcess;
}

// ============================================================
// HELPERS
// ============================================================

/**
 * Kill a child process with two-stage shutdown:
 * SIGTERM immediately, SIGKILL after 5s if still alive.
 */
function killContainer(child: ChildProcess): void {
    try {
        child.kill("SIGTERM");
    } catch {
        // Already dead
        return;
    }
    setTimeout(() => {
        try {
            child.kill("SIGKILL");
        } catch {
            // Already dead
        }
    }, 5_000);
}

// ============================================================
// START REAUTH FLOW
// ============================================================

/**
 * Orchestrate headful browser re-auth flow in Docker container.
 *
 * @param options - Configuration for the re-auth flow
 * @returns Result with success/failure and optional handle
 */
export async function startReauthFlow(
    options: ReauthFlowOptions,
): Promise<ReauthResult> {
    const rawNoVncPort = process.env.OPENALTER_NOVNC_PORT;
    const parsedNoVncPort = rawNoVncPort ? Number(rawNoVncPort) : NaN;
    const defaultNoVncPort =
        Number.isInteger(parsedNoVncPort) && parsedNoVncPort >= 1 && parsedNoVncPort <= 65535
            ? parsedNoVncPort
            : 15900;

    const {
        credentialManager,
        audit,
        timeoutMs = 300_000,
        containerReadyTimeoutMs = 30_000,
        dockerImage = process.env.OPENALTER_SCRAPER_IMAGE ?? "openalter-scraper:latest",
        dockerNetwork = process.env.OPENALTER_LOGIN_NETWORK ?? "openalter-login-net",
        noVncPort = defaultNoVncPort,
        onReady,
        spawnFn = spawn,
    } = options;

    // Audit: reauth started
    audit?.({
        actor: "operator",
        action: "credential.reauth_started",
        target: "twitter_session",
        metadata: { type: "twitter_session" },
    });

    // Spawn Docker container
    const containerName = `openalter-reauth-${Date.now()}`;
    let child: ChildProcess;

    try {
        child = spawnFn(
            "docker",
            [
                "run",
                "--rm",
                "--network", dockerNetwork,
                "--name", containerName,
                // noVNC access for the operator
                "-p", `127.0.0.1:${noVncPort}:5900`,
                // SI-13 trust boundary: non-root, cap-drop, read-only, no-new-privileges
                "--user", "1000:1000",
                "--read-only",
                "--tmpfs", "/tmp:size=1g",
                "--shm-size", "1gb",
                "--cap-drop=ALL",
                "--security-opt", "no-new-privileges:true",
                "--pids-limit", "200",
                dockerImage,
                // Override CMD to launch login server (entrypoint is /bin/bash)
                "scripts/run-login-server.sh",
            ],
            { stdio: ["pipe", "pipe", "pipe"] },
        );

        // Surface container stderr to parent — otherwise errors are silently
        // buffered in the pipe and lost. Keep credential values out of logs (SI-20).
        if (child.stderr) {
            child.stderr.on("data", (chunk: Buffer) => {
                process.stderr.write(`[reauth:${containerName}] ${chunk.toString()}`);
            });
        }
    } catch (err) {
        const error = `Failed to spawn Docker container: ${(err as Error).message}`;
        audit?.({
            actor: "system",
            action: "credential.reauth_completed",
            target: "twitter_session",
            metadata: { success: false, error },
        });
        return { success: false, error };
    }

    try {
        return await runReauthSession(
            child,
            credentialManager,
            audit,
            containerReadyTimeoutMs,
            timeoutMs,
            onReady,
        );
    } finally {
        killContainer(child);
    }
}

// ============================================================
// SESSION RUNNER
// ============================================================

async function runReauthSession(
    child: ChildProcess,
    credentialManager: CredentialManager,
    audit: AuditFunction | undefined,
    containerReadyTimeoutMs: number,
    timeoutMs: number,
    onReady: (() => void) | undefined,
): Promise<ReauthResult> {
    if (!child.stdout) {
        const error = "Container stdout not available";
        audit?.({
            actor: "system",
            action: "credential.reauth_completed",
            target: "twitter_session",
            metadata: { success: false, error },
        });
        return { success: false, error };
    }

    // Create a shared message queue that buffers ALL messages from the start.
    // This prevents race conditions between sequential waitForMessage calls.
    const queue = new MessageQueue(child.stdout);

    // Wait for {"type":"ready"} within containerReadyTimeoutMs
    const readyResult = await queue.waitFor("ready", containerReadyTimeoutMs);

    if (!readyResult.received) {
        const error = "timeout: container not ready";
        audit?.({
            actor: "system",
            action: "credential.reauth_completed",
            target: "twitter_session",
            metadata: { success: false, error },
        });
        queue.destroy();
        return { success: false, error };
    }

    onReady?.();

    // Wait for {"type":"cookies","value":"...","handle":"@user"} within timeoutMs
    const cookieResult = await queue.waitFor("cookies", timeoutMs);

    if (!cookieResult.received || !cookieResult.data) {
        const error = "timeout: login not completed";
        audit?.({
            actor: "system",
            action: "credential.reauth_completed",
            target: "twitter_session",
            metadata: { success: false, error },
        });
        queue.destroy();
        return { success: false, error };
    }

    // Login container emits {type:"cookies", platform:"twitter", cookies:[…], handle}.
    // Store as JSON of the cookie array so buildScraperBootstrap can forward it
    // verbatim to inject_credentials.
    const { cookies, handle } = cookieResult.data as {
        cookies: unknown[];
        handle?: string;
    };

    if (!Array.isArray(cookies) || cookies.length === 0) {
        const error = "login container returned no cookies";
        audit?.({
            actor: "system",
            action: "credential.reauth_completed",
            target: "twitter_session",
            metadata: { success: false, error },
        });
        queue.destroy();
        return { success: false, error };
    }

    await credentialManager.set(
        "twitter_session",
        "twitter_session",
        JSON.stringify(cookies),
        { associated_handle: handle },
    );

    // Audit: reauth completed
    audit?.({
        actor: "system",
        action: "credential.reauth_completed",
        target: "twitter_session",
        metadata: { success: true, handle },
    });

    queue.destroy();
    return { success: true, handle };
}

// ============================================================
// MESSAGE QUEUE — buffered readline message consumer
// ============================================================

interface WaitResult {
    received: boolean;
    data?: Record<string, unknown>;
}

/**
 * Buffered message queue for readline.
 * Attaches a single listener at construction time and buffers
 * all parsed JSON messages. waitFor() checks the buffer first,
 * then waits for new messages — no messages are ever lost.
 */
class MessageQueue {
    private readonly buffer: Record<string, unknown>[] = [];
    private readonly rl: readline.Interface;
    private readonly waiters: Array<{
        type: string;
        resolve: (result: WaitResult | PromiseLike<WaitResult>) => void;
    }> = [];
    private closed = false;

    constructor(stdout: NodeJS.ReadableStream) {
        this.rl = readline.createInterface({
            input: stdout,
            crlfDelay: Infinity,
        });

        this.rl.on("line", (line: string) => {
            try {
                const msg = JSON.parse(line) as Record<string, unknown>;
                // Check if any waiter wants this message type
                const idx = this.waiters.findIndex(
                    (w) => w.type === msg.type,
                );
                if (idx !== -1) {
                    const waiter = this.waiters.splice(idx, 1)[0];
                    waiter.resolve({ received: true, data: msg });
                } else {
                    // Buffer for future waitFor() calls
                    this.buffer.push(msg);
                }
            } catch {
                // Invalid JSON — skip
            }
        });

        this.rl.on("close", () => {
            this.closed = true;
            // Reject all pending waiters
            for (const waiter of this.waiters) {
                waiter.resolve({ received: false });
            }
            this.waiters.length = 0;
        });
    }

    /**
     * Wait for a message of a specific type.
     * Checks buffer first (in case message was already received),
     * then waits for new messages up to timeoutMs.
     */
    waitFor(
        messageType: string,
        timeoutMs: number,
    ): Promise<WaitResult> {
        // Check buffer first
        const idx = this.buffer.findIndex((m) => m.type === messageType);
        if (idx !== -1) {
            const msg = this.buffer.splice(idx, 1)[0];
            return Promise.resolve({ received: true, data: msg });
        }

        // Stream already closed — no more messages possible
        if (this.closed) {
            return Promise.resolve({ received: false });
        }

        // Wait for future message
        return new Promise((resolve) => {
            const waiter = { type: messageType, resolve };
            this.waiters.push(waiter);

            const timer = setTimeout(() => {
                const i = this.waiters.indexOf(waiter);
                if (i !== -1) {
                    this.waiters.splice(i, 1);
                    resolve({ received: false });
                }
            }, timeoutMs);

            // Override resolve to also clear timer
            const originalResolve = waiter.resolve;
            waiter.resolve = (result: WaitResult | PromiseLike<WaitResult>) => {
                clearTimeout(timer);
                originalResolve(result);
            };
        });
    }

    destroy(): void {
        this.rl.close();
    }
}

