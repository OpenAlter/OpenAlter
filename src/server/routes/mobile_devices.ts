// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: admin-only mobile device management.
 *
 * GET    /api/v1/mobile/devices          — list all devices (revoked + active).
 * DELETE /api/v1/mobile/devices/:id      — revoke a device.
 * POST   /api/v1/mobile/devices/:id/rotate — start a rotation window.
 *
 * NOTE: scope `admin` is enforced at the mount point in routes/index.ts.
 * Rotation only opens a PairingWindow — it does NOT deliver the code
 * anywhere the phone can read it. Admin communicates the code out-of-band.
 */

import { Router, type Request, type Response } from "express";
import { ApiError } from "../errors.js";
import { PairingWindowBusyError } from "../pairing_window.js";
import type { RouteDependencies } from "./types.js";

export function mobileDevicesRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.get("/", (_req: Request, res: Response) => {
        const rows = deps.mobile!.deviceRepo.list();
        res.json({
            data: rows.map((r) => ({
                id: r.id,
                device_name: r.device_name,
                token_prefix: r.token_prefix,
                scopes: safeScopes(r.scopes_json),
                created_at: r.created_at,
                last_used_at: r.last_used_at,
                revoked_at: r.revoked_at,
                expires_at: r.expires_at,
                rotation_pending: r.rotation_pending === 1,
            })),
        });
    });

    router.delete("/:id", (req: Request, res: Response) => {
        const id = req.params.id as string;
        const changed = deps.mobile!.deviceRepo.revoke(id);
        if (!changed) {
            throw ApiError.notFound(`Device ${id} not found or already revoked`);
        }
        deps.audit.log("operator", "mobile.device_revoked", id, {});
        res.status(204).send();
    });

    router.post("/:id/rotate", (req: Request, res: Response) => {
        const id = req.params.id as string;
        const row = deps.mobile!.deviceRepo.get(id);
        if (!row || row.revoked_at !== null) {
            throw ApiError.notFound(`Active device ${id} not found`);
        }
        const body = (req.body ?? {}) as { ttlDays?: number; overlapDays?: number };
        const ttlDays = clampInt(body.ttlDays, 1, 3650, deps.mobile!.config.default_token_ttl_days);
        const overlapDays = clampInt(body.overlapDays, 0, 90, deps.mobile!.config.rotation_overlap_days);

        try {
            const { code, expiresAt } = deps.mobile!.pairingWindow.openRotate({
                mode: "rotate",
                deviceId: id,
                previousScopes: safeScopes(row.scopes_json),
                previousExpiresAt: row.expires_at,
                ttlDays,
                overlapDays,
                windowMinutes: deps.mobile!.config.pair_window_minutes,
            });
            deps.mobile!.deviceRepo.markRotationPending(id, null);
            deps.audit.log("operator", "mobile.rotation_started", id, {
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

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const n = typeof value === "number" && Number.isInteger(value) ? value : fallback;
    return Math.max(min, Math.min(max, n));
}
