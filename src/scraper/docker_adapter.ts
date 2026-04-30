// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 2 — DockerScraperAdapter
 *
 * Implements ScraperAdapter using a Docker container + IPC session.
 * Credential assembly: twitter_session via stdin, proxy via env vars.
 *
 * Security invariants:
 * SI-26: Proxy via env vars only (HTTP_PROXY/HTTPS_PROXY).
 * SI-27: Container inherits NO env from Core (env: {} base + explicit proxy vars).
 * SI-28: twitter_session validated BEFORE container spawn.
 * SI-29: Container name includes timestamp suffix.
 *
 * @module scraper/docker_adapter
 */

import { spawn } from "node:child_process";

import type {
    ScraperAdapter,
    ScraperResult,
    HealthCheckResult,
    DockerSessionResult,
} from "./adapter.js";
import { buildProxyEnv, resolveProxyUrl } from "./proxy_env.js";
import type { IpcManager } from "../core/ipc_manager.js";
import type { IpcCallbacks } from "../core/ipc_manager.js";
import type { CredentialManager } from "../credentials/manager.js";
import { handleCredentialExpired } from "../credentials/ipc_delivery.js";
import { buildScraperBootstrap } from "./bootstrap.js";
import type { AuditFunction } from "../core/audit.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { IpcCommentsDataMessage, IpcWriteResultMessage } from "../schemas/ipc_messages.js";

// ============================================================
// TYPES
// ============================================================

export interface DockerAdapterConfig {
    /** Docker image for scraper container. */
    image: string;
    /** Docker network for scraping sessions. */
    network: string;
    /** Container name prefix (timestamp appended at runtime). [SI-29] */
    containerNamePrefix: string;
    /** Max session duration in ms. */
    sessionTimeoutMs: number;
    /** Heartbeat timeout in ms (passed to IpcManager). */
    heartbeatTimeoutMs: number;
}

export interface DockerAdapterDeps {
    credentialManager: CredentialManager;
    ipcManager: IpcManager;
    auditLogger: AuditFunction;
    engagementCallbacks?: {
        onCommentsData: (
            postId: string,
            comments: IpcCommentsDataMessage["comments"],
        ) => void | Promise<void>;
        onWriteResult: (result: IpcWriteResultMessage) => void | Promise<void>;
    };
}

// ============================================================
// DOCKER SCRAPER ADAPTER
// ============================================================

export class DockerScraperAdapter implements ScraperAdapter {
    readonly name = "docker" as const;

    private lastSessionResult: DockerSessionResult | undefined;
    private sessionStatus: "idle" | "running" | "error" = "idle";
    private currentSendCommand: ((data: string) => void) | undefined;

    constructor(
        private readonly config: DockerAdapterConfig,
        private readonly deps: DockerAdapterDeps,
    ) {}

    // ---------------------------------------------------------------
    // getSendCommand() — exposed to engagement pipeline [M3 wiring point]
    // ---------------------------------------------------------------

    /**
     * Get current sendCommand for engagement pipeline.
     * Returns undefined if no active session.
     *
     * Orchestrator calls this DURING scrape() via pipelineDeps wiring.
     * Pattern (main.ts):
     *   pipelineDeps.sendCommand = (data) => {
     *       const fn = dockerAdapter.getSendCommand();
     *       if (fn) fn(data);
     *   };
     */
    getSendCommand(): ((data: string) => void) | undefined {
        return this.currentSendCommand;
    }

    /** Get last session result for API status endpoint */
    getLastSessionResult(): DockerSessionResult | undefined {
        return this.lastSessionResult;
    }

    /** Get current session status */
    getSessionStatus(): "idle" | "running" | "error" {
        return this.sessionStatus;
    }

    // ---------------------------------------------------------------
    // scrape() — ScraperAdapter implementation
    // ---------------------------------------------------------------

    async scrape(options?: { signal?: AbortSignal }): Promise<ScraperResult> {
        const scrapedAt = new Date().toISOString();
        const signal = options?.signal;
        if (signal?.aborted) {
            throw signal.reason ?? new Error("aborted");
        }

        // [SI-28] Validate twitter_session BEFORE spawning container
        const twitterStatus = this.deps.credentialManager.getStatus("twitter_session");
        if (twitterStatus !== "active") {
            this.lastSessionResult = {
                status: "credential_error",
                postsReceived: 0,
                credentialExpired: true,
                error: `twitter_session is ${twitterStatus}`,
            };
            this.sessionStatus = "error";

            this.deps.auditLogger({
                actor: "system",
                action: "scraper_start",
                target: "docker",
                metadata: {
                    skipped: true,
                    reason: `twitter_session is ${twitterStatus}`,
                },
            });

            return {
                posts: [],
                metadata: {
                    source: "docker:skipped",
                    scrapedAt,
                    rawCount: 0,
                    invalidCount: 0,
                    validCount: 0,
                },
            };
        }

        // Build credential + scrape_feed bootstrap for stdin (SI-20/21).
        // Fails closed if twitter_session is missing/malformed — we'd rather
        // surface the error than spawn a container that will hang.
        let credentialPayload: string;
        try {
            credentialPayload = buildScraperBootstrap({
                credentialManager: this.deps.credentialManager,
                audit: this.deps.auditLogger,
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.lastSessionResult = {
                status: "credential_error",
                postsReceived: 0,
                credentialExpired: true,
                error: message,
            };
            this.sessionStatus = "error";
            this.deps.auditLogger({
                actor: "system",
                action: "scraper_start",
                target: "docker",
                metadata: { skipped: true, reason: message },
            });
            return {
                posts: [],
                metadata: {
                    source: "docker:skipped",
                    scrapedAt,
                    rawCount: 0,
                    invalidCount: 0,
                    validCount: 0,
                },
            };
        }

        // Build proxy env [SI-26, SI-27]
        const proxyValue = resolveProxyUrl(this.deps.credentialManager);
        const { env: proxyEnv } = buildProxyEnv(proxyValue);

        // Build Docker args [SI-29]
        const containerName = `${this.config.containerNamePrefix}-${Date.now()}`;
        const dockerArgs = [
            "run", "--rm", "--interactive",
            "--network", this.config.network,
            "--name", containerName,
            // [SI-26] Proxy via -e flags (never --env-file)
            ...Object.entries(proxyEnv).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
            this.config.image,
        ];

        // Collect posts
        const posts: NormalizedPost[] = [];
        this.sessionStatus = "running";

        this.deps.auditLogger({
            actor: "system",
            action: "scraper_start",
            target: "docker",
            metadata: {
                containerName,
                image: this.config.image,
                network: this.config.network,
                proxyConfigured: proxyValue !== undefined,
            },
        });

        // Build IPC callbacks
        const ipcCallbacks: IpcCallbacks = {
            onPost: (post) => {
                posts.push(post);
            },
            onError: (code, message) => {
                this.deps.auditLogger({
                    actor: "scraper",
                    action: "scraper_crash",
                    target: "docker",
                    metadata: { code, message },
                });
            },
            onDone: () => {
                // Session completing — result Promise will resolve
            },
            onCrash: (exitCode, signal) => {
                this.deps.auditLogger({
                    actor: "system",
                    action: "scraper_crash",
                    target: "docker",
                    metadata: { exitCode, signal, containerName },
                });
            },
            onHeartbeatTimeout: () => {
                this.deps.auditLogger({
                    actor: "system",
                    action: "scraper_timeout",
                    target: "docker",
                    metadata: { containerName, type: "heartbeat" },
                });
            },
            onLineDropped: (reason, rawLine) => {
                this.deps.auditLogger({
                    actor: "system",
                    action: "post_dropped",
                    target: "docker",
                    metadata: { reason, rawLine },
                });
            },
            onCredentialExpired: async (credentialId) => {
                await handleCredentialExpired(
                    this.deps.credentialManager,
                    credentialId,
                    this.deps.auditLogger,
                );
            },
            // Engagement callbacks — wired from deps
            onCommentsData: this.deps.engagementCallbacks?.onCommentsData,
            onWriteResult: this.deps.engagementCallbacks?.onWriteResult,
        };

        // Start session (keeps stdin open for sendCommand)
        const handle = this.deps.ipcManager.startSession(
            {
                command: "docker",
                args: dockerArgs,
                credentials: credentialPayload,
                env: {},  // [SI-27] empty base — proxy injected via -e args above
                heartbeatTimeoutMs: this.config.heartbeatTimeoutMs,
            },
            ipcCallbacks,
        );

        // Expose sendCommand to engagement pipeline [M3 wiring point]
        this.currentSendCommand = handle.sendCommand;

        // Apply session timeout (separate from heartbeat)
        const timeoutId = setTimeout(() => {
            this.deps.auditLogger({
                actor: "system",
                action: "scraper_timeout",
                target: "docker",
                metadata: {
                    containerName,
                    timeoutMs: this.config.sessionTimeoutMs,
                    type: "session",
                },
            });
            // Kill container via docker stop
            try {
                spawn("docker", ["stop", containerName]);
            } catch {
                // spawn error — container may already be stopped
            }
        }, this.config.sessionTimeoutMs);

        // Honor external abort (cycle timeout) — actively stop the container so
        // the next cycle doesn't briefly run alongside this one. The `aborted`
        // flag is set by our listener; we only throw if the listener fired
        // (i.e. abort caused the unwind), not if abort happens to fire after
        // a natural completion.
        let aborted = false;
        const onAbort = (): void => {
            aborted = true;
            this.deps.auditLogger({
                actor: "system",
                action: "scraper_timeout",
                target: "docker",
                metadata: { containerName, type: "abort" },
            });
            try {
                spawn("docker", ["stop", containerName]);
            } catch {
                // already stopped
            }
        };
        if (signal) {
            if (signal.aborted) {
                onAbort();
            } else {
                signal.addEventListener("abort", onAbort, { once: true });
            }
        }

        // Wait for session to complete
        let ipcResult;
        try {
            ipcResult = await handle.result;
        } finally {
            clearTimeout(timeoutId);
            signal?.removeEventListener("abort", onAbort);
        }

        if (aborted) {
            throw signal?.reason ?? new Error("aborted");
        }

        // Clear sendCommand after session ends
        this.currentSendCommand = undefined;

        // Map IPC result to DockerSessionResult
        const dockerResult: DockerSessionResult = {
            status: ipcResult.status === "completed" ? "completed"
                : ipcResult.status === "timeout" ? "timeout"
                : "crashed",
            postsReceived: posts.length,
            credentialExpired: false,
        };
        this.lastSessionResult = dockerResult;
        this.sessionStatus = dockerResult.status === "completed" ? "idle" : "error";

        this.deps.auditLogger({
            actor: "system",
            action: "scraper_done",
            target: "docker",
            metadata: {
                containerName,
                status: dockerResult.status,
                postsReceived: dockerResult.postsReceived,
                ipcStatus: ipcResult.status,
                exitCode: ipcResult.exitCode,
            },
        });

        return {
            posts,
            metadata: {
                source: `docker:${containerName}`,
                scrapedAt,
                rawCount: ipcResult.postsReceived,
                invalidCount: ipcResult.postsReceived - posts.length,
                validCount: posts.length,
            },
        };
    }

    // ---------------------------------------------------------------
    // healthCheck() — ScraperAdapter implementation
    // ---------------------------------------------------------------

    async healthCheck(): Promise<HealthCheckResult> {
        // Check docker --version
        try {
            await this.runDockerCommand(["--version"]);
        } catch {
            return {
                ok: false,
                message: "Docker not available: docker --version failed",
            };
        }

        // Check image exists
        try {
            await this.runDockerCommand(["image", "inspect", this.config.image]);
        } catch {
            return {
                ok: false,
                message: `Docker image not found: ${this.config.image}`,
            };
        }

        return {
            ok: true,
            message: `Docker ready: ${this.config.image}`,
        };
    }

    // ---------------------------------------------------------------
    // Private helpers
    // ---------------------------------------------------------------

    /**
     * Run a docker command and return a promise that resolves on exit 0.
     * Rejects on error or non-zero exit code.
     */
    private runDockerCommand(args: string[]): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            try {
                const proc = spawn("docker", args, {
                    stdio: ["ignore", "pipe", "pipe"],
                    env: {},
                });
                proc.on("error", (err) => reject(err));
                proc.on("close", (code) => {
                    if (code === 0) {
                        resolve();
                    } else {
                        reject(new Error(`docker ${args[0]} exited with code ${code}`));
                    }
                });
            } catch (err) {
                reject(err);
            }
        });
    }
}
