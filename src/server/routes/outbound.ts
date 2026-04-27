// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11+13 — Outbound API Routes
 * @module server/routes/outbound
 *
 * Shell 11: POST /check — Test text against Outbound Filter
 * Shell 13: Queue management endpoints for Comment Engagement
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { RouteDependencies } from "./types.js";
import { runOutboundFilter } from "../../outbound/filter.js";
import {
    HashMismatchError,
    RateLimitError,
    EngagementDisabledError,
    NoActiveSessionError,
} from "../../engagement/queue_manager.js";

// ============================================================================
// Validation
// ============================================================================

const OutboundCheckBodySchema = z.object({
    text: z.string().min(1, "text is required").max(10000),
});

const ApproveBodySchema = z.object({
    text_hash: z.string().length(64),
});

const EditBodySchema = z.object({
    text: z.string().min(1).max(280),
});

// ============================================================================
// Router
// ============================================================================

export function outboundRouter(deps: RouteDependencies): Router {
    const router = Router();

    // ── Shell 11: POST /check — Standalone filter test ────────

    router.post("/check", async (req: Request, res: Response) => {
        const parsed = OutboundCheckBodySchema.safeParse(req.body);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid request body", parsed.error.flatten());
        }

        const { text } = parsed.data;

        const operatorIdentity = { name: undefined, email: undefined };
        const ethicalBoundaries: string[] = [];

        const result = await runOutboundFilter(
            text,
            operatorIdentity,
            ethicalBoundaries,
            null,
            deps.db,
        );

        deps.audit.log("system", "outbound_filter_check", undefined, {
            action: result.action,
            pii_detected: result.pii.piiDetected,
            boundary_result: result.boundary.result,
        });

        res.json({
            passed: result.passed,
            action: result.action,
            scrubbed_text: result.scrubbed_text,
            report: {
                pii: {
                    detected: result.pii.piiDetected,
                    actions: result.pii.actions,
                },
                boundary: {
                    result: result.boundary.result,
                    violated_boundary: result.boundary.violated_boundary,
                    confidence: result.boundary.confidence,
                    suggestion: result.boundary.suggestion,
                },
                metadata: {
                    timing_logged: result.metadata.timing_logged,
                },
            },
        });
    });

    // ── Shell 13: Queue management endpoints ──────────────────

    /** Guard: queueManager must be available */
    function requireQueueManager(res: Response): boolean {
        if (!deps.queueManager) {
            res.status(503).json({ error: "Queue manager not available" });
            return false;
        }
        return true;
    }

    /** GET / — All pending entries */
    router.get("/", (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;
        const pending = deps.queueManager!.getPending();
        res.json(pending);
    });

    /** GET /history — All entries (last 7 days) */
    router.get("/history", (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;
        const history = deps.queueManager!.getHistory();
        res.json(history);
    });

    /** GET /status — Queue status summary */
    router.get("/status", (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;
        const status = deps.queueManager!.getStatus();
        res.json(status);
    });

    /** POST /:id/approve — Approve entry for sending */
    router.post("/:id/approve", async (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;

        const id = parseInt(String(req.params.id), 10);
        if (isNaN(id)) {
            throw ApiError.badRequest("Invalid outbound ID");
        }

        const parsed = ApproveBodySchema.safeParse(req.body);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid request body", parsed.error.flatten());
        }

        try {
            const result = await deps.queueManager!.approve(id, parsed.data.text_hash);
            res.json(result);
        } catch (err) {
            if (err instanceof HashMismatchError) { res.status(409).json({ error: err.message }); return; }
            if (err instanceof RateLimitError) { res.status(429).json({ error: err.message }); return; }
            if (err instanceof EngagementDisabledError) { res.status(403).json({ error: err.message }); return; }
            if (err instanceof NoActiveSessionError) { res.status(503).json({ error: err.message }); return; }
            throw err;
        }
    });

    /** POST /:id/edit — Edit proposed text (re-runs filter) */
    router.post("/:id/edit", async (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;

        const id = parseInt(String(req.params.id), 10);
        if (isNaN(id)) {
            throw ApiError.badRequest("Invalid outbound ID");
        }

        const parsed = EditBodySchema.safeParse(req.body);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid request body", parsed.error.flatten());
        }

        const result = await deps.queueManager!.edit(id, parsed.data.text);
        res.json(result);
    });

    /** POST /:id/discard — Discard entry */
    router.post("/:id/discard", async (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;

        const id = parseInt(String(req.params.id), 10);
        if (isNaN(id)) {
            throw ApiError.badRequest("Invalid outbound ID");
        }

        await deps.queueManager!.discard(id);
        res.json({ success: true });
    });

    /** POST /kill-switch — Emergency stop */
    router.post("/kill-switch", async (req: Request, res: Response) => {
        if (!requireQueueManager(res)) return;

        deps.audit.log("operator", "engagement_kill_switch", undefined, {});

        const result = await deps.queueManager!.killSwitch();
        res.json(result);
    });

    return router;
}
