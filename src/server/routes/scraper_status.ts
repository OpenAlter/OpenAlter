// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 4 — Scraper Status API
 *
 * GET /api/v1/scraper/status
 * Returns adapter type, Docker availability, session status.
 *
 * @module server/routes/scraper_status
 */

import { Router } from "express";
import type { RouteDependencies } from "./types.js";

/** Response type for GET /api/v1/scraper/status */
export interface ScraperStatusResponse {
    adapter: "docker" | "file" | "stdin";
    dockerAvailable: boolean;
    imageFound: boolean;
    sessionStatus: "idle" | "running" | "error";
    lastSessionResult?: {
        status: string;
        postsReceived: number;
        credentialExpired: boolean;
        error?: string;
    };
}

export function scraperStatusRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.get("/status", async (_req, res) => {
        try {
            const adapterName = deps.adapter?.name ?? "file";

            // Base response for non-Docker adapters
            const statusInfo: ScraperStatusResponse = {
                adapter: adapterName as "docker" | "file" | "stdin",
                dockerAvailable: false,
                imageFound: false,
                sessionStatus: "idle",
            };

            // Enrich if DockerScraperAdapter
            if (adapterName === "docker" && deps.adapter) {
                // Dynamic property check — avoids importing DockerScraperAdapter
                const dockerAdapter = deps.adapter as {
                    getSessionStatus?(): string;
                    getLastSessionResult?(): unknown;
                    healthCheck?(): Promise<{ ok: boolean; message: string }>;
                };

                if (dockerAdapter.getSessionStatus) {
                    statusInfo.sessionStatus =
                        dockerAdapter.getSessionStatus() as "idle" | "running" | "error";
                }
                if (dockerAdapter.getLastSessionResult) {
                    statusInfo.lastSessionResult =
                        dockerAdapter.getLastSessionResult() as ScraperStatusResponse["lastSessionResult"];
                }
                if (dockerAdapter.healthCheck) {
                    try {
                        const health = await dockerAdapter.healthCheck();
                        // dockerAvailable = Docker CLI works (even if image missing)
                        statusInfo.dockerAvailable =
                            health.ok || health.message.includes("image not found");
                        statusInfo.imageFound = health.ok;
                    } catch {
                        statusInfo.dockerAvailable = false;
                        statusInfo.imageFound = false;
                    }
                }
            }

            res.json(statusInfo);
        } catch {
            res.status(500).json({ error: "Failed to get scraper status" });
        }
    });

    return router;
}
