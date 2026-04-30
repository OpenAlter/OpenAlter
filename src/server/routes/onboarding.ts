// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — Onboarding HTTP routes.
 *
 * GET  /api/v1/onboarding/archetypes → admin-only, lists bundled archetypes
 * POST /api/v1/onboarding/apply      → admin-only, runs the applier
 * POST /api/v1/onboarding/reset      → admin-only, clears the flag (+ optional wipe)
 *
 * Admin scope is enforced at mount time in routes/index.ts, so each handler
 * can assume the caller is authorised.
 *
 * Apply concurrency is serialised by a module-level lock; overlapping calls
 * return 409 (the plan's V5 test pattern).
 */

import * as path from "node:path";
import { Router, type Request, type Response } from "express";
import { z } from "zod";

import { ApiError } from "../errors.js";
import { ResolvedProfileSchema, ResetBodySchema } from "../../onboarding/schema.js";
import { validateImportedYaml } from "../../values/validator.js";
import type { ArchetypeLoader } from "../../onboarding/archetype-loader.js";
import {
    applyOnboarding,
    resetOnboarding,
    type ApplierDeps,
} from "../../onboarding/applier.js";
import { runWithApplyLock } from "../../onboarding/apply-lock.js";
import {
    getArchetypeIds,
    isPathBSentinel,
} from "../../onboarding/archetype_ids.js";
import type { RouteDependencies } from "./types.js";

/**
 * The core route deps don't carry the ArchetypeLoader (it's Shell-17-only),
 * so the factory takes it as a separate arg wired in main.ts.
 */
export interface OnboardingRouteDeps {
    archetypeLoader: ArchetypeLoader;
    /** Config directory — used to populate absolute YAML paths in ApplyResult. */
    configDir: string;
}

export function onboardingRouter(
    deps: RouteDependencies,
    onboardingDeps: OnboardingRouteDeps,
): Router {
    const router = Router();
    const { archetypeLoader, configDir } = onboardingDeps;

    // ── GET /archetypes ───────────────────────────────────────────────────
    router.get("/archetypes", (_req: Request, res: Response) => {
        const archetypes = archetypeLoader.list();
        res.json({ archetypes });
    });

    // ── POST /apply ────────────────────────────────────────────────────────
    router.post("/apply", async (req: Request, res: Response) => {
        if (!deps.configManager) {
            throw ApiError.internal("Config manager not available");
        }

        const parsed = ResolvedProfileSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid onboarding profile", parsed.error.flatten());
        }

        const profile = parsed.data;

        // Validate every archetype_id resolves via the loader. Path B
        // sentinels (imported-chatgpt|claude|other) have no YAML and skip
        // this lookup; `blank` validates normally against blank.yaml.
        for (const id of profile.archetype_ids) {
            if (isPathBSentinel(id)) continue;
            if (archetypeLoader.getById(id) == null) {
                throw ApiError.badRequest(`Unknown archetype_id "${id}"`);
            }
        }

        const applierDeps: ApplierDeps = {
            configManager: deps.configManager,
            db: deps.db,
            audit: deps.audit,
            configDir,
        };

        const lockResult = await runWithApplyLock(() =>
            applyOnboarding(profile, applierDeps),
        );

        if (lockResult.locked) {
            res.status(409).json({
                error: "CONFLICT",
                message: "Another onboarding apply is in progress",
            });
            return;
        }

        const outcome = lockResult.value;
        if (outcome.kind === "validation_error") {
            res.status(400).json({
                error: "VALIDATION_ERROR",
                message: outcome.message,
            });
            return;
        }
        if (outcome.kind === "partial") {
            res.status(500).json({
                error: "PARTIAL_APPLY",
                message: outcome.message,
                seeded_counts: outcome.seeded_counts,
            });
            return;
        }

        res.json(outcome.result);
    });

    // ── POST /validate-import ─────────────────────────────────────────────
    router.post("/validate-import", (req: Request, res: Response) => {
        const body = req.body as { yaml?: unknown } | undefined;
        const yaml = body?.yaml;
        if (typeof yaml !== "string") {
            throw ApiError.badRequest(
                "Request body must include a 'yaml' string field",
            );
        }

        const result = validateImportedYaml(yaml);

        // Audit any prompt-injection scrubs so the operator can investigate
        // their AI assistant's output if the count looks suspicious.
        if (result.scrubbed_count > 0) {
            deps.audit.log("operator", "validate_import.scrubbed", "import", {
                scrubbed_count: result.scrubbed_count,
                truncated_count: result.truncated_count,
                ok: result.ok,
            });
        }

        res.json(result);
    });

    // ── POST /reset ────────────────────────────────────────────────────────
    router.post("/reset", async (req: Request, res: Response) => {
        if (!deps.configManager) {
            throw ApiError.internal("Config manager not available");
        }

        // Accept wipe_seeds from either query string or body for convenience.
        const wipeFromQuery = req.query.wipe_seeds;
        const bodyParsed = ResetBodySchema.safeParse(req.body ?? {});
        const wipeFromBody = bodyParsed.success ? bodyParsed.data.wipe_seeds : false;
        const wipe =
            wipeFromQuery === "true" ||
            wipeFromQuery === "1" ||
            wipeFromBody === true;

        const prevArchetypeIds = getArchetypeIds(
            deps.configManager.getOperatorConfig(),
        );

        const applierDeps: ApplierDeps = {
            configManager: deps.configManager,
            db: deps.db,
            audit: deps.audit,
            configDir,
        };

        const result = await resetOnboarding(prevArchetypeIds, wipe, applierDeps);
        res.json(result);
    });

    return router;
}

// Re-export the Zod schemas so tests can import from one place.
export {
    ResolvedProfileSchema,
    ApplyResultSchema,
    ResetBodySchema,
} from "../../onboarding/schema.js";

// Keep z import alive for future evolution.
export const _zod = z;

// Deterministic helper used by tests to derive a default configDir.
export function defaultConfigDirFrom(cwd: string): string {
    return path.join(cwd, "config");
}
