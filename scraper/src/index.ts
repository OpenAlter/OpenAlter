// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Entrypoint
 *
 * Mode detection: --mode login | scrape
 * SIGTERM handler: graceful shutdown
 *
 * Login mode:  VNC + headful browser → manual auth → cookies → exit
 * Scrape mode: IPC commands → browser launch → scroll → intercept → done
 */

import { IpcHandler } from "./ipc/handler.js";
import type { CoreCommand } from "./ipc/protocol.js";
import { BrowserManager } from "./browser/manager.js";
import { TwitterAdapter } from "./adapters/twitter/adapter.js";
import { VncServer } from "./login/vnc-server.js";
import { runLoginFlow } from "./login/flow.js";
import { ScrapeSession } from "./session.js";

// ─── Mode detection ──────────────────────────────────────────────────

function getMode(): "login" | "scrape" {
    const args = process.argv.slice(2);
    const modeIndex = args.indexOf("--mode");
    if (modeIndex !== -1 && args[modeIndex + 1]) {
        const mode = args[modeIndex + 1];
        if (mode === "login" || mode === "scrape") {
            return mode;
        }
    }
    // Default to scrape mode
    return "scrape";
}

// ─── Main ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
    const mode = getMode();
    const ipc = new IpcHandler();
    const startTime = Date.now();

    // ── SIGTERM handler (shared between modes) ──
    let shuttingDown = false;

    if (mode === "login") {
        // ═══════════════════════════════════════════
        // Login mode: VNC + browser → manual auth
        // ═══════════════════════════════════════════
        const adapter = new TwitterAdapter();
        const browserManager = new BrowserManager();
        const vncServer = new VncServer();

        const shutdown = async (): Promise<void> => {
            if (shuttingDown) return;
            shuttingDown = true;
            await browserManager.close();
            await vncServer.stop();
            ipc.destroy();
            process.exit(0);
        };

        process.on("SIGTERM", () => void shutdown());
        process.on("SIGINT", () => void shutdown());

        ipc.startHeartbeat();

        try {
            await runLoginFlow({
                adapter,
                browserManager,
                ipc,
                vncServer,
            });
        } catch (err) {
            ipc.send({
                type: "error",
                code: "BROWSER_CRASH",
                message: `Login flow failed: ${String(err)}`,
            });
        } finally {
            ipc.destroy();
            process.exit(0);
        }
        return;
    }

    // ═══════════════════════════════════════════
    // Scrape mode: IPC-driven command loop
    // ═══════════════════════════════════════════
    const session = new ScrapeSession(ipc);

    const shutdown = async (): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;

        session.stop();

        // Send done message with stats
        ipc.send({
            type: "done",
            stats: {
                postsScraped: session.stats.postsScraped,
                errorsEncountered: session.stats.errorsEncountered,
                durationMs: Date.now() - startTime,
            },
        });

        await session.close();
        ipc.destroy();
        process.exit(0);
    };

    process.on("SIGTERM", () => void shutdown());
    process.on("SIGINT", () => void shutdown());

    // Start heartbeat
    ipc.startHeartbeat();

    // Serialize command handling: readline fires "line" events eagerly, but
    // inject_credentials (browser launch) must complete before scrape_feed
    // runs, otherwise scrape_feed sees credentialsInjected=false and bails.
    let commandChain: Promise<void> = Promise.resolve();

    async function dispatch(cmd: CoreCommand): Promise<void> {
        try {
            switch (cmd.cmd) {
                case "inject_credentials":
                    await session.handleInjectCredentials(cmd);
                    break;

                case "scrape_feed":
                    await session.handleScrapeFeed(cmd);
                    // After feed scraping completes, send done
                    if (!shuttingDown) {
                        ipc.send({
                            type: "done",
                            stats: {
                                postsScraped: session.stats.postsScraped,
                                errorsEncountered: session.stats.errorsEncountered,
                                durationMs: Date.now() - startTime,
                            },
                        });
                    }
                    break;

                case "scrape_comments":
                    await session.handleScrapeComments(cmd);
                    break;

                case "stop":
                    await shutdown();
                    break;
            }
        } catch (err) {
            session.stats.errorsEncountered++;
            ipc.send({
                type: "error",
                code: "COMMAND_ERROR",
                message: `Command ${cmd.cmd} failed: ${String(err)}`,
            });
        }
    }

    ipc.onCommand((cmd: CoreCommand) => {
        commandChain = commandChain.then(() => dispatch(cmd));
    }, (_code, _message) => {
        session.stats.errorsEncountered++;
        // Error already sent to stdout by IpcHandler
    });
}

// Run
main().catch((err) => {
    process.stderr.write(`Fatal: ${String(err)}\n`);
    process.exit(1);
});
