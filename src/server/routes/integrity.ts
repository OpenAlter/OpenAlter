// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 4 — Integrity API Routes
 *
 * GET /api/v1/integrity — cached last report
 * POST /api/v1/integrity/recheck — fresh check
 * GET /api/v1/integrity/guardian-panic — independent panic file read
 *
 * @module server/routes/integrity
 */

import { Router } from "express";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { runIntegrityChecks } from "../../core/integrity.js";
import { checkPanicFile } from "../../core/guardian_verify.js";
import type { IntegrityReport } from "../../types/integrity.js";
import type { RouteDependencies } from "./types.js";

// ═══════════════════════════════════════════════════════════════
// Cached report state
// ═══════════════════════════════════════════════════════════════

let cachedReport: IntegrityReport | null = null;

/** Set the cached integrity report (called from startup). */
export function setCachedIntegrityReport(report: IntegrityReport): void {
    cachedReport = report;
}

// ═══════════════════════════════════════════════════════════════
// Router
// ═══════════════════════════════════════════════════════════════

export function integrityRouter(deps: RouteDependencies): Router {
    const router = Router();
    // Project root relative to server module
    const projectRoot = join(import.meta.dirname, "..", "..", "..");
    const manifestPath = join(projectRoot, "integrity.json");

    /**
     * GET /api/v1/integrity — Returns last integrity report
     */
    router.get("/", (_req, res) => {
        if (!cachedReport) {
            res.json({
                status: "unknown",
                message: "No integrity check has been performed yet",
            });
            return;
        }

        res.json(cachedReport);
    });

    /**
     * POST /api/v1/integrity/recheck — Run a fresh integrity check
     */
    router.post("/recheck", async (_req, res) => {
        try {
            const report = await runIntegrityChecks(manifestPath, {
                projectRoot,
                db: deps.db.getRawDatabase() as unknown as { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } },
                configDir: join(projectRoot, "config"),
            });

            cachedReport = report;
            res.json(report);
        } catch (err) {
            res.status(500).json({
                error: "Integrity check failed",
                message: (err as Error).message,
            });
        }
    });

    /**
     * GET /api/v1/integrity/guardian-panic — Independent panic file read
     * This endpoint reads directly from filesystem, bypassing Core state.
     * Even if Core is compromised, this shows the real panic status.
     */
    router.get("/guardian-panic", (_req, res) => {
        const panic = checkPanicFile(projectRoot);

        if (!panic) {
            res.json({ panic: false });
            return;
        }

        res.json({
            panic: true,
            details: panic,
        });
    });

    return router;
}
