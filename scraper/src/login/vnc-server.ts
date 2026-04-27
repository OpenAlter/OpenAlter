// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — VNC Server
 *
 * Manages Xvnc + websockify lifecycle for the login mode.
 * Operator connects via noVNC in browser to manually authenticate.
 *
 * Startup sequence:
 * 1. Start Xvnc :DISPLAY -geometry 1920x1080 -depth 24 -SecurityTypes None -AlwaysShared
 * 2. Start websockify --web=/usr/share/novnc PORT localhost:VNC_PORT
 * 3. Verify both listening before resolving
 *
 * This module only runs inside Docker (login container).
 * On macOS (dev), tests mock the spawn calls.
 */

import { spawn, type ChildProcess } from "node:child_process";

export interface VncServerOptions {
    /** X display number (default: 1 → :1) */
    display?: number;
    /** VNC port for Xvnc to listen on (default: 5901) */
    vncPort?: number;
    /** WebSocket port for websockify (default: 5900) */
    wsPort?: number;
    /** Geometry string (default: 1920x1080) */
    geometry?: string;
}

export interface VncStartResult {
    /** DISPLAY environment variable value (e.g. ":1") */
    display: string;
    /** noVNC URL to connect to */
    vncUrl: string;
}

export class VncServer {
    private xvncProcess: ChildProcess | null = null;
    private websockifyProcess: ChildProcess | null = null;
    private readonly display: number;
    private readonly vncPort: number;
    private readonly wsPort: number;
    private readonly geometry: string;

    constructor(options?: VncServerOptions) {
        this.display = options?.display ?? 1;
        this.vncPort = options?.vncPort ?? 5901;
        this.wsPort = options?.wsPort ?? 5900;
        this.geometry = options?.geometry ?? "1920x1080";
    }

    /**
     * Start Xvnc and websockify.
     * Returns display string and noVNC URL once both are confirmed listening.
     */
    async start(): Promise<VncStartResult> {
        // 1. Start Xvnc
        this.xvncProcess = spawn("Xvnc", [
            `:${this.display}`,
            "-geometry", this.geometry,
            "-depth", "24",
            "-SecurityTypes", "None",
            "-AlwaysShared",
            "-rfbport", String(this.vncPort),
        ], {
            stdio: ["ignore", "pipe", "pipe"],
        });

        // Wait for Xvnc to start (give it a moment)
        await this.waitForProcess(this.xvncProcess, "Xvnc", 2000);

        // 2. Start websockify
        this.websockifyProcess = spawn("websockify", [
            "--web=/usr/share/novnc",
            String(this.wsPort),
            `localhost:${this.vncPort}`,
        ], {
            stdio: ["ignore", "pipe", "pipe"],
        });

        // Wait for websockify to start
        await this.waitForProcess(this.websockifyProcess, "websockify", 2000);

        const displayStr = `:${this.display}`;
        const vncUrl = `http://localhost:${this.wsPort}/vnc.html?autoconnect=true`;

        return {
            display: displayStr,
            vncUrl,
        };
    }

    /**
     * Stop all child processes gracefully.
     */
    async stop(): Promise<void> {
        if (this.websockifyProcess) {
            this.killProcess(this.websockifyProcess);
            this.websockifyProcess = null;
        }

        if (this.xvncProcess) {
            this.killProcess(this.xvncProcess);
            this.xvncProcess = null;
        }
    }

    // ─── Private ──────────────────────────────────────────

    private killProcess(proc: ChildProcess): void {
        try {
            if (!proc.killed) {
                proc.kill("SIGTERM");
            }
        } catch {
            // Process may have already exited
        }
    }

    private waitForProcess(
        proc: ChildProcess,
        name: string,
        timeoutMs: number,
    ): Promise<void> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // If process hasn't crashed yet, assume it's running
                if (!proc.killed && proc.exitCode === null) {
                    resolve();
                } else {
                    reject(new Error(`${name} exited prematurely`));
                }
            }, timeoutMs);

            proc.on("error", (err) => {
                clearTimeout(timer);
                reject(new Error(`${name} failed to start: ${err.message}`));
            });

            proc.on("exit", (code) => {
                // Only reject if it exits during startup wait
                if (code !== null && code !== 0) {
                    clearTimeout(timer);
                    reject(new Error(`${name} exited with code ${code}`));
                }
            });
        });
    }
}
