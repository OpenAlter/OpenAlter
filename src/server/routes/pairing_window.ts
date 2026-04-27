// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: admin-only pairing-window endpoint.
 *
 * POST   /api/v1/mobile/pairing-window — open a window
 *   body: { mode: "new"|"rotate", deviceName?, deviceId?, ttlDays?, overlapDays? }
 *   200  → { code, expiresAt }
 *   409  → { error: "EBUSY", expiresIn } when already active
 *   409  → { error: "ENAME" } when name is in use (mode="new")
 *
 * DELETE /api/v1/mobile/pairing-window — close active window (idempotent 204)
 *
 * All three entry points (CLI, dashboard rotate, `--cancel`) flow through
 * this router so failure modes surface identically.
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { PairingWindowBusyError } from "../pairing_window.js";
import type { RouteDependencies } from "./types.js";

const OpenBodySchema = z.object({
    mode: z.enum(["new", "rotate"]),
    deviceName: z.string().min(1).max(80).optional(),
    deviceId: z.string().min(1).max(64).optional(),
    ttlDays: z.number().int().min(1).max(3650).optional(),
    overlapDays: z.number().int().min(0).max(90).optional(),
});

export function pairingWindowRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.post("/", (req: Request, res: Response) => {
        const parsed = OpenBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid pairing-window body", parsed.error.flatten());
        }
        const body = parsed.data;
        const cfg = deps.mobile!.config;
        const ttlDays = body.ttlDays ?? cfg.default_token_ttl_days;
        const overlapDays = body.overlapDays ?? cfg.rotation_overlap_days;

        try {
            if (body.mode === "new") {
                if (!body.deviceName) {
                    throw ApiError.badRequest("deviceName is required for mode=new");
                }
                const existing = deps.mobile!.deviceRepo.findActiveByName(body.deviceName);
                if (existing) {
                    throw new ApiError(
                        409,
                        "ENAME",
                        `An active device is already registered with name "${body.deviceName}"`,
                    );
                }
                const { code, expiresAt } = deps.mobile!.pairingWindow.openNew({
                    mode: "new",
                    deviceName: body.deviceName,
                    ttlDays,
                    windowMinutes: cfg.pair_window_minutes,
                });
                deps.audit.log("operator", "mobile.pairing_window_opened", body.deviceName, {
                    mode: "new",
                    ttl_days: ttlDays,
                });
                res.json({ code, expiresAt });
                return;
            }

            // mode === "rotate"
            if (!body.deviceId) {
                throw ApiError.badRequest("deviceId is required for mode=rotate");
            }
            const row = deps.mobile!.deviceRepo.get(body.deviceId);
            if (!row || row.revoked_at !== null) {
                throw ApiError.notFound(`Active device ${body.deviceId} not found`);
            }
            const { code, expiresAt } = deps.mobile!.pairingWindow.openRotate({
                mode: "rotate",
                deviceId: body.deviceId,
                previousScopes: safeScopes(row.scopes_json),
                previousExpiresAt: row.expires_at,
                ttlDays,
                overlapDays,
                windowMinutes: cfg.pair_window_minutes,
            });
            deps.mobile!.deviceRepo.markRotationPending(body.deviceId, null);
            deps.audit.log("operator", "mobile.pairing_window_opened", body.deviceId, {
                mode: "rotate",
                ttl_days: ttlDays,
                overlap_days: overlapDays,
            });
            res.json({ code, expiresAt });
        } catch (err) {
            if (err instanceof PairingWindowBusyError) {
                throw new ApiError(409, "EBUSY", "Pairing window already active", {
                    expiresIn: err.expiresIn,
                });
            }
            throw err;
        }
    });

    router.delete("/", (_req: Request, res: Response) => {
        deps.mobile!.pairingWindow.close();
        deps.audit.log("operator", "mobile.pairing_window_cancelled", undefined, {});
        res.status(204).send();
    });

    router.get("/status", (_req: Request, res: Response) => {
        const snap = deps.mobile!.pairingWindow.snapshot();
        if (!snap) {
            res.json({ active: false });
            return;
        }
        // Never return the code itself here — the dashboard already has it
        // from the POST response, and a later poll caller (e.g. the pairing
        // modal after navigation) should not be able to recover it.
        res.json({
            active: true,
            expiresAt: new Date(snap.expiresAt).toISOString(),
            mode: snap.mode,
            attemptsRemaining: snap.attemptsRemaining,
        });
    });

    return router;
}

function safeScopes(json: string): string[] {
    try {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
    } catch {
        return [];
    }
}
