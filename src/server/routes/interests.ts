// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — L3 interests CRUD for the dashboard filter editor.
 *
 * GET    /api/v1/filters/interests           → current interests map
 * PUT    /api/v1/filters/interests/:name     → create or replace
 * DELETE /api/v1/filters/interests/:name     → remove
 *
 * Writes flow through ConfigManager.update("filters", …), so the atomic
 * rename-on-disk path and whole-config Zod re-parse from the edit pipeline
 * are reused verbatim. The main.ts runPipeline closure re-reads filters
 * per cycle (hot-reload), so edits take effect on the next scheduled run.
 *
 * Scope: admin only. Mounted via requireScope("admin") in routes/index.ts.
 */

import { Router, type Request, type Response } from "express";
import { ApiError } from "../errors.js";
import { InterestSchema, type FiltersConfig } from "../../config/schemas.js";
import type { RouteDependencies } from "./types.js";

/**
 * Name constraints: 1–64 chars, ASCII letters/digits/space/hyphen/underscore,
 * must start with a letter or digit. Keeps URLs clean (no encoding surprises)
 * and matches what the dashboard chip renderer can display unclipped.
 */
const INTEREST_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,63}$/i;

const PutBodySchema = InterestSchema;

function summarize(v: unknown): unknown {
    if (typeof v === "string" && v.length > 200) return `${v.slice(0, 200)}… (${v.length} chars)`;
    return v;
}

export function interestsRouter(deps: RouteDependencies): Router {
    const router = Router();

    if (!deps.configManager) {
        // Degenerate router — mounting path still works but handlers 503.
        router.use((_req, res) => {
            res.status(503).json({ error: "UNAVAILABLE", message: "Config manager not available" });
        });
        return router;
    }
    const configManager = deps.configManager;

    router.get("/", (_req: Request, res: Response) => {
        const filters = configManager.getFiltersConfig();
        res.json({ interests: filters.layer3.interests });
    });

    router.put("/:name", async (req: Request, res: Response) => {
        const name = req.params.name as string;
        if (!INTEREST_NAME_RE.test(name)) {
            throw ApiError.badRequest(
                "Invalid interest name — 1–64 chars, ASCII letters/digits/space/_/- only, must start with a letter or digit",
            );
        }
        const parsed = PutBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid interest body", parsed.error.flatten());
        }

        const result = await configManager.update("filters", (draft) => {
            const d = draft as FiltersConfig;
            d.layer3.interests = { ...d.layer3.interests, [name]: parsed.data };
            return d;
        });

        if (!result.success) {
            deps.audit.log("operator", "filters.interest.rejected", name, {
                error: result.error,
            });
            res.status(400).json({
                ok: false,
                error: "VALIDATION_ERROR",
                message: result.error,
            });
            return;
        }
        await configManager.reload();

        deps.audit.log("operator", "filters.interest.put", name, {
            keywords: parsed.data.keywords.length,
            description_summary: summarize(parsed.data.description),
        });

        res.json({ ok: true, name, interest: parsed.data });
    });

    router.delete("/:name", async (req: Request, res: Response) => {
        const name = req.params.name as string;
        if (!INTEREST_NAME_RE.test(name)) {
            throw ApiError.badRequest("Invalid interest name");
        }
        const current = configManager.getFiltersConfig().layer3.interests;
        if (!(name in current)) {
            throw ApiError.notFound(`Interest "${name}" does not exist`);
        }

        const result = await configManager.update("filters", (draft) => {
            const d = draft as FiltersConfig;
            const next = { ...d.layer3.interests };
            delete next[name];
            d.layer3.interests = next;
            return d;
        });

        if (!result.success) {
            res.status(400).json({
                ok: false,
                error: "VALIDATION_ERROR",
                message: result.error,
            });
            return;
        }
        await configManager.reload();

        deps.audit.log("operator", "filters.interest.delete", name, {});
        res.json({ ok: true });
    });

    return router;
}

// exported for test assertions
export const _INTEREST_NAME_RE = INTEREST_NAME_RE;
export const _PutBodySchema = PutBodySchema;
