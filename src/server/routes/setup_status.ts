// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 M1 — Setup Status Route
 *
 * GET /api/v1/setup/status
 * Public endpoint (no auth) — registered BEFORE auth middleware.
 * Used by Dashboard Getting Started panel.
 *
 * @module server/routes/setup_status
 */

import { Router, type Request, type Response } from "express";
import type { DatabaseManager } from "../../storage/database.js";
import type { CredentialManager } from "../../credentials/manager.js";
import type { ConfigManager } from "../../config/manager.js";
import { isAnyPlatformConnected } from "../../platforms/connections.js";
import { getCachedValuesStatus } from "./values.js";

// ── Types ─────────────────────────────────────────────────

export interface SetupStatusDeps {
    db: DatabaseManager;
    credentialManager?: CredentialManager;
    /** Shell 17: present when onboarding flag should be checked. */
    configManager?: ConfigManager;
}

export interface SetupStatus {
    needsTwitterAuth: boolean;
    needsFirstCycle: boolean;
    needsValues: boolean;
    /** Shell 17: true when operator.yaml has no onboarding.completed_at. */
    needsOnboarding: boolean;
    complete: boolean;
}

// ── Factory ───────────────────────────────────────────────

export function createSetupStatusRouter(deps: SetupStatusDeps): Router {
    const router = Router();

    router.get("/status", (_req: Request, res: Response) => {
        try {
            // Need at least one connected platform. Today: Twitter only.
            // The helper is the single extension point for future platforms.
            let needsTwitterAuth = true;
            if (deps.credentialManager) {
                try {
                    needsTwitterAuth = !isAnyPlatformConnected(deps.credentialManager);
                } catch {
                    needsTwitterAuth = true;
                }
            }

            // Check first cycle (reads DB — survives restarts)
            const { cycleCount } = deps.db.getSystemStats();
            const needsFirstCycle = cycleCount === 0;

            // Check values engine — inactive when no operator values configured (or all rejected).
            const needsValues = !getCachedValuesStatus().active;

            // Shell 17: onboarding completion flag lives in operator.yaml.
            // Absent configManager (test harnesses) → onboarding considered
            // not needed so we don't block legacy status consumers.
            let needsOnboarding = false;
            if (deps.configManager) {
                try {
                    const op = deps.configManager.getOperatorConfig();
                    needsOnboarding = op.onboarding?.completed_at == null;
                } catch {
                    needsOnboarding = true;
                }
            }

            const status: SetupStatus = {
                needsTwitterAuth,
                needsFirstCycle,
                needsValues,
                needsOnboarding,
                complete:
                    !needsTwitterAuth &&
                    !needsFirstCycle &&
                    !needsValues &&
                    !needsOnboarding,
            };

            res.json(status);
        } catch {
            // Non-fatal — setup status is best-effort
            res.json({
                needsTwitterAuth: true,
                needsFirstCycle: true,
                needsValues: true,
                needsOnboarding: true,
                complete: false,
            } satisfies SetupStatus);
        }
    });

    return router;
}
