// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 5 — Scheduler Routes
 *
 * GET /status    — scheduler status
 * POST /start    — start scheduler
 * POST /stop     — stop scheduler
 * POST /trigger  — trigger immediate cycle
 * POST /pause    — pause scheduling
 * POST /resume   — resume scheduling
 *
 * @module server/routes/scheduler_routes
 */

import { Router, type Request, type Response } from "express";
import { ApiError } from "../errors.js";
import type { RouteDependencies } from "./types.js";

export function schedulerRouter(deps: RouteDependencies): Router {
    const router = Router();

    if (!deps.scheduler) {
        // If no scheduler provided, all routes return 503
        router.all("/*", (_req: Request, res: Response) => {
            res.status(503).json({ error: "SERVICE_UNAVAILABLE", message: "Scheduler not configured" });
        });
        return router;
    }

    const scheduler = deps.scheduler;

    // GET /status
    router.get("/status", (_req: Request, res: Response) => {
        res.json({ data: scheduler.getStatus() });
    });

    // POST /start
    router.post("/start", async (_req: Request, res: Response) => {
        try {
            await scheduler.start();
            res.json({ data: { action: "started", status: scheduler.getStatus() } });
        } catch (err) {
            throw ApiError.conflict((err as Error).message);
        }
    });

    // POST /stop
    router.post("/stop", async (_req: Request, res: Response) => {
        await scheduler.stop();
        res.json({ data: { action: "stopped", status: scheduler.getStatus() } });
    });

    // POST /trigger
    router.post("/trigger", async (_req: Request, res: Response) => {
        try {
            const result = await scheduler.trigger();
            res.json({ data: { action: "triggered", result } });
        } catch (err) {
            throw ApiError.conflict((err as Error).message);
        }
    });

    // POST /pause
    router.post("/pause", (_req: Request, res: Response) => {
        scheduler.pause();
        res.json({ data: { action: "paused", status: scheduler.getStatus() } });
    });

    // POST /resume
    router.post("/resume", (_req: Request, res: Response) => {
        scheduler.resume();
        res.json({ data: { action: "resumed", status: scheduler.getStatus() } });
    });

    return router;
}
