// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — filter dry-run endpoint.
 *
 * POST /api/v1/filters/dry-run  { text, author?, lang? }
 *   → Runs the pasted text through L1 → L2 → L3 using the live config,
 *     returns the per-layer verdict. Persists nothing.
 *
 * Hits Ollama twice (L2 + L3) per call and can take 30 s on CPU, so we
 * cap at 5 requests / minute / token via rate-limiter-flexible. That's
 * roughly the cadence an operator can meaningfully interpret results at
 * anyway — higher rates are almost certainly a runaway client.
 *
 * Scope: admin only. Mounted via requireScope("admin") in routes/index.ts.
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { RateLimiterMemory } from "rate-limiter-flexible";
import { ApiError } from "../errors.js";
import { runDryRun } from "../../pipeline/dry_run.js";
import type { RouteDependencies } from "./types.js";

const DryRunBodySchema = z.object({
    text: z.string().min(1).max(10000),
    author: z.string().min(1).max(255).optional(),
    lang: z.string().length(2).optional(),
});

export function filtersRouter(deps: RouteDependencies): Router {
    const router = Router();

    const limiter = new RateLimiterMemory({
        points: 5,
        duration: 60,
    });

    router.post("/dry-run", async (req: Request, res: Response) => {
        if (!deps.configManager) throw ApiError.internal("Config manager not available");
        if (!deps.ollama) {
            res.status(503).json({
                error: "UNAVAILABLE",
                message: "Ollama client not wired — dry-run not available",
            });
            return;
        }

        // Rate-limit per token hash — admin scope means this is always a
        // single operator, but rapid-fire clicks still shouldn't queue up
        // LLM work. Key on the bearer token (hashed by authMiddleware into
        // req.auth), fall back to IP if auth is somehow missing.
        const rlKey = req.auth?.kind === "admin"
            ? "admin"  // single admin token — one bucket for the whole dashboard
            : `ip:${req.socket.remoteAddress ?? "unknown"}`;
        try {
            await limiter.consume(rlKey);
        } catch (rej) {
            const retryAfterMs = (rej as { msBeforeNext?: number }).msBeforeNext ?? 1000;
            res.set("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
            res.status(429).json({
                error: "TOO_MANY_REQUESTS",
                message: "Dry-run limited to 5 requests / minute",
            });
            return;
        }

        const parsed = DryRunBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid dry-run body", parsed.error.flatten());
        }

        const operatorCfg = deps.configManager.getOperatorConfig();
        const filtersCfg = deps.configManager.getFiltersConfig();

        const valuesFragments = deps.valuesEngine
            ? { l2: deps.valuesEngine.getL2Fragment(), l3: deps.valuesEngine.getL3Fragment() }
            : undefined;

        try {
            const result = await runDryRun(parsed.data, operatorCfg, filtersCfg, {
                ollama: deps.ollama,
                valuesFragments,
            });

            deps.audit.log("operator", "filters.dry_run", "/api/v1/filters/dry-run", {
                verdict: result.verdict,
                text_length: parsed.data.text.length,
                elapsed_ms: result.elapsedMs,
            });

            res.json(result);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            deps.audit.log("operator", "filters.dry_run.error", "/api/v1/filters/dry-run", {
                error: msg,
            });
            throw ApiError.internal(`Dry-run failed: ${msg}`);
        }
    });

    return router;
}
