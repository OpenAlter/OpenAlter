// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 2 — Values Status Route
 * @module server/routes/values
 *
 * GET /api/v1/values — Returns current values engine status.
 * Reads from a cached snapshot set at startup (or empty if no values).
 *
 * Cache is WRITE-ONCE AT STARTUP via setCachedValuesStatus (called from main.ts).
 * No runtime mutation path exists in v1. If a reload path is added, populate
 * `lastError` on failure so the widget can surface it.
 */

import { Router } from "express";
import type { RouteDependencies } from "./types.js";
import type { ValuesCategory } from "../../types/values.js";

/** Cached values status — set by main.ts at startup */
export interface ValuesStatus {
    active: boolean;
    categories: ValuesCategory[];
    /** Counts reflect VALIDATED values, not raw YAML entries. */
    counts: Record<ValuesCategory, number>;
    /** Validated (sanitized, prompt-injection-filtered) value strings. */
    values: Record<ValuesCategory, string[]>;
    /** Silent-rejection notices (e.g. "epistemic: 1 of 3 values rejected ..."). Empty array when clean. */
    warnings: string[];
    /**
     * Reserved for future runtime reload paths. Always null in v1 (write-once cache).
     * If populated by a future reload path, the widget should render it as a red
     * error block above the warnings block.
     */
    lastError: string | null;
}

const emptyStatus = (): ValuesStatus => ({
    active: false,
    categories: [],
    counts: {
        epistemic: 0,
        deliberative: 0,
        ethical_boundaries: 0,
        communication: 0,
    },
    values: {
        epistemic: [],
        deliberative: [],
        ethical_boundaries: [],
        communication: [],
    },
    warnings: [],
    lastError: null,
});

let cachedValuesStatus: ValuesStatus = emptyStatus();

/** Called by main.ts to set the values status at startup. Write-once in v1. */
export function setCachedValuesStatus(status: ValuesStatus): void {
    cachedValuesStatus = status;
}

/** Read the cached status. Used by setup_status to derive needsValues. */
export function getCachedValuesStatus(): ValuesStatus {
    return cachedValuesStatus;
}

/** GET /api/v1/values */
export function valuesRouter(_deps: RouteDependencies): Router {
    const router = Router();

    router.get("/", (_req, res) => {
        res.json(cachedValuesStatus);
    });

    return router;
}
