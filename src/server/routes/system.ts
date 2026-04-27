// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 5 — System Router
 *
 * GET /status     — aggregated system health
 * GET /cycles     — cycle history from cycle_metrics
 * GET /anomalies  — anomalies from audit_log
 *
 * @module server/routes/system
 */

import { Router, type Request, type Response } from "express";
import type { RouteDependencies } from "./types.js";

export function systemRouter(deps: RouteDependencies): Router {
    const router = Router();

    // GET /status — aggregated health
    router.get("/status", async (_req: Request, res: Response) => {
        // 1. Ollama health (optional)
        let ollama: { ok: boolean; version?: string; models?: string[]; error?: string } = { ok: false };
        if (deps.ollamaHealthCheck) {
            try {
                ollama = await deps.ollamaHealthCheck();
            } catch (err) {
                ollama = { ok: false, error: (err as Error).message };
            }
        }

        // 2. Database stats
        const dbStats = deps.db.getSystemStats();
        const database = { ok: true, ...dbStats };

        // 3. Scheduler status
        const scheduler = deps.scheduler?.getStatus() ?? { state: "unavailable" };

        // 4. Scraper health (optional)
        let scraper: { adapter: string; ok: boolean; message: string } = {
            adapter: "unknown",
            ok: false,
            message: "No adapter configured",
        };
        if (deps.adapter) {
            try {
                const health = await deps.adapter.healthCheck();
                scraper = { adapter: deps.adapter.name, ...health };
            } catch (err) {
                scraper = { adapter: deps.adapter.name, ok: false, message: (err as Error).message };
            }
        }

        // 5. Pipeline summary
        const schedulerStatus = deps.scheduler?.getStatus();
        const pipeline = {
            lastCycleAt: schedulerStatus?.lastCycleAt ?? null,
            totalPostsProcessed: dbStats.postCount,
        };

        res.json({ data: { ollama, database, scheduler, scraper, pipeline } });
    });

    // GET /cycles — cycle history
    router.get("/cycles", (req: Request, res: Response) => {
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
        const cycles = deps.db.getCycleHistory(limit);
        res.json({ data: cycles });
    });

    // GET /anomalies — anomalies from audit_log
    router.get("/anomalies", (req: Request, res: Response) => {
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
        const entries = deps.db.getAuditLog({ actions: ["anomaly_detected"], limit, offset: 0 });
        res.json({ data: entries });
    });

    return router;
}
