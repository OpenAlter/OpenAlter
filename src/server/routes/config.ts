// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — Dashboard config editor.
 *
 * GET  /api/v1/config                 → allowlist metadata + current values
 * PATCH /api/v1/config                → single-field write (dot-path)
 * GET  /api/v1/config/runtime-mode    → detectRuntimeMode() output
 * POST /api/v1/config/restart         → graceful shutdown (Docker auto-restart)
 *
 * Scope guard (`requireScope("admin")`) is applied at mount time in
 * routes/index.ts, not per-handler — one check, zero risk of forgetting it
 * on a future handler added here.
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { detectRuntimeMode } from "../runtime_mode.js";
import { setShuttingDown } from "../app.js";
import {
    DASHBOARD_WRITABLE_PATHS,
    getAllowlistEntry,
    isWritablePath,
} from "../config/dashboard_allowlist.js";
import type { FiltersConfig, OperatorConfig } from "../../config/schemas.js";
import type { RouteDependencies } from "./types.js";

const PatchBodySchema = z.object({
    path: z.string().min(1),
    value: z.unknown(),
});

/**
 * Read a dot-path out of an object. Returns undefined on miss.
 */
function readDotPath(obj: unknown, dotPath: string): unknown {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cur: any = obj;
    for (const seg of dotPath.split(".")) {
        if (cur == null || typeof cur !== "object") return undefined;
        cur = cur[seg];
    }
    return cur;
}

/**
 * Mutate a nested object at dot-path. Creates intermediate plain objects
 * as needed. Used inside ConfigManager.update() patch callback — the full
 * object is Zod-validated right after, so an invalid shape is rejected.
 */
function writeDotPath(obj: Record<string, unknown>, dotPath: string, value: unknown): void {
    const segs = dotPath.split(".");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cur: any = obj;
    for (let i = 0; i < segs.length - 1; i++) {
        const seg = segs[i];
        if (cur[seg] == null || typeof cur[seg] !== "object") {
            cur[seg] = {};
        }
        cur = cur[seg];
    }
    cur[segs[segs.length - 1]] = value;
}

/**
 * For audit metadata: booleans/numbers pass through; long strings truncate.
 * Not a secret redactor — the allowlist guarantees no secret paths are
 * reachable here; a regression test enforces that.
 */
function summarize(v: unknown): unknown {
    if (typeof v === "string" && v.length > 200) {
        return `${v.slice(0, 200)}… (${v.length} chars)`;
    }
    return v;
}

/** First path segment selects the YAML file; "filters.*" lives in filters.yaml. */
function configFileFor(dotPath: string): "operator" | "filters" {
    return dotPath.startsWith("filters.") ? "filters" : "operator";
}

function pickAllowlistedValues(
    operatorCfg: OperatorConfig,
    filtersCfg: FiltersConfig,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const entry of DASHBOARD_WRITABLE_PATHS) {
        const root = configFileFor(entry.path) === "filters" ? filtersCfg : operatorCfg;
        // Strip the "filters." / (implicit) "operator." prefix before walking.
        const relPath = entry.path.startsWith("filters.")
            ? entry.path.slice("filters.".length)
            : entry.path;
        out[entry.path] = readDotPath(root, relPath);
    }
    return out;
}

export function configRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.get("/", (_req: Request, res: Response) => {
        if (!deps.configManager) {
            throw ApiError.internal("Config manager not available");
        }
        const operatorCfg = deps.configManager.getOperatorConfig();
        const filtersCfg = deps.configManager.getFiltersConfig();
        res.json({
            entries: DASHBOARD_WRITABLE_PATHS,
            values: pickAllowlistedValues(operatorCfg, filtersCfg),
        });
    });

    router.get("/runtime-mode", (_req: Request, res: Response) => {
        res.json(detectRuntimeMode());
    });

    router.patch("/", async (req: Request, res: Response) => {
        if (!deps.configManager) {
            throw ApiError.internal("Config manager not available");
        }
        const parsed = PatchBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid patch body", parsed.error.flatten());
        }
        const { path, value } = parsed.data;

        if (!isWritablePath(path)) {
            deps.audit.log("operator", "config.patch_denied", path, {
                reason: "not_allowlisted",
                value_summary: summarize(value),
            });
            res.status(403).json({
                ok: false,
                error: "FORBIDDEN",
                reason: "not_allowlisted",
                message: `Path "${path}" is not dashboard-writable`,
            });
            return;
        }

        const entry = getAllowlistEntry(path)!;
        const targetFile = configFileFor(path);
        // filters.* paths live under filters.yaml; strip the prefix before
        // walking the draft (which is the parsed FiltersConfig, not a
        // wrapping object).
        const relPath = targetFile === "filters" ? path.slice("filters.".length) : path;

        const result = await deps.configManager.update(targetFile, (draft) => {
            writeDotPath(draft as Record<string, unknown>, relPath, value);
            return draft;
        });

        if (!result.success) {
            deps.audit.log("operator", "config.patch_rejected", path, {
                error: result.error,
                value_summary: summarize(value),
            });
            res.status(400).json({
                ok: false,
                error: "VALIDATION_ERROR",
                message: result.error,
            });
            return;
        }

        // ConfigManager.update() already swaps the in-memory cache and
        // (Shell 17 M1.5) fans out to onReload listeners — ValuesEngine
        // picks up identity.values.* / .self_description edits transitively.
        // A follow-up reload() would just fire the listeners a second time.
        deps.audit.log("operator", "config.patch", path, {
            value: summarize(value),
            restart_required: entry.restartRequired,
        });

        res.json({
            ok: true,
            warnings: result.warnings ?? [],
            restartRequired: entry.restartRequired,
        });
    });

    router.post("/restart", (req: Request, res: Response) => {
        const mode = detectRuntimeMode();
        if (!mode.canRestart) {
            res.status(409).json({ ok: false, mode });
            return;
        }

        deps.audit.log("operator", "server.restart", "/api/v1/config/restart", {
            socket_ip: req.socket.remoteAddress ?? "unknown",
            mode: mode.kind,
        });

        setShuttingDown(true);
        res.json({ ok: true });

        // 500 ms buffer: response flushes and the flag propagates to any
        // concurrent /health poll before SIGTERM hits.
        setTimeout(() => process.kill(process.pid, "SIGTERM"), 500).unref();
    });

    return router;
}
