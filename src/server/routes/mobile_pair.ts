// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: /api/v1/pair — unauthenticated, active only during a pairing
 * window. Mounted behind mobileIpGuard + per-IP rate limit (see routes/index).
 *
 * Phone POSTs `{ code, device_name }`. On valid code, server generates a
 * 32-byte base64url token, stores bcrypt hash + 8-char prefix, and returns
 * the token to the phone.
 *
 * Rotation mode keeps the overlap contract alive: the old row is renamed
 * ("<name> (rotating)"), its expires_at is capped at min(existing, now +
 * overlapDays), and the new row takes the clean name. All four writes run
 * inside one DB transaction. See DatabaseManager.rotateMobileDevice.
 *
 * Outside a window: 404 (NOT 403 — 404 hides endpoint existence).
 */

import { Router, type Request, type Response } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { RouteDependencies } from "./types.js";
import type { Scope } from "../auth/scope_middleware.js";

const PairBodySchema = z.object({
    code: z.string().regex(/^\d{6}$/, "code must be a 6-digit string"),
    device_name: z.string().min(1).max(80),
});

const DEFAULT_MOBILE_SCOPES: Scope[] = ["mobile:read", "mobile:feedback", "mobile:rescue"];

export function mobilePairRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.post("/", async (req: Request, res: Response) => {
        const mobile = deps.mobile!;
        if (!mobile.pairingWindow.isActive()) {
            throw ApiError.notFound("Not found");
        }

        const parsed = PairBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid pair body", parsed.error.flatten());
        }
        const { code, device_name } = parsed.data;

        const result = mobile.pairingWindow.verify(code);
        if (!result.ok) {
            deps.audit.log("system", "mobile.pair_attempt_failed", device_name, {
                reason: result.reason,
            });
            if (result.reason === "not_active") {
                throw ApiError.notFound("Not found");
            }
            if (result.reason === "exhausted") {
                throw ApiError.unauthorized("Too many invalid attempts; window closed");
            }
            throw new ApiError(403, "FORBIDDEN", "Invalid code");
        }

        const winState = result.state;
        const token = randomBytes(32).toString("base64url");
        const prefix = token.slice(0, 8);
        const hash = await bcrypt.hash(token, mobile.config.bcrypt_rounds);

        const ttlDays = winState.ttlDays;
        const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();

        let deviceId: string;
        let scopes: Scope[];
        let deviceNameToStore: string;

        if (winState.mode === "new") {
            if (winState.deviceName !== device_name) {
                deps.audit.log("system", "mobile.pair_attempt_failed", device_name, {
                    reason: "name_mismatch",
                });
                throw ApiError.badRequest("device_name does not match window");
            }
            if (mobile.deviceRepo.findActiveByName(device_name)) {
                throw new ApiError(409, "ENAME", "Device name is already in use");
            }
            deviceId = randomUUID();
            scopes = DEFAULT_MOBILE_SCOPES;
            deviceNameToStore = device_name;
            mobile.deviceRepo.create({
                id: deviceId,
                deviceName: deviceNameToStore,
                tokenHash: hash,
                tokenPrefix: prefix,
                scopes,
                expiresAt,
            });
            deps.audit.log("operator", "mobile.pair_issued", deviceId, {
                device_name: deviceNameToStore,
                token_prefix: prefix,
                ttl_days: ttlDays,
            });
        } else {
            if (!winState.deviceId) {
                throw ApiError.internal("Rotation window missing deviceId");
            }
            const oldRow = mobile.deviceRepo.get(winState.deviceId);
            if (!oldRow || oldRow.revoked_at !== null) {
                throw ApiError.notFound("Rotation target device not found");
            }
            deviceId = randomUUID();
            scopes = (winState.previousScopes as Scope[] | undefined) ?? DEFAULT_MOBILE_SCOPES;
            deviceNameToStore = oldRow.device_name;

            const now = Date.now();
            const overlapDays = winState.overlapDays ?? mobile.config.rotation_overlap_days;
            const overlapCap = new Date(now + overlapDays * 24 * 60 * 60 * 1000).getTime();
            const existingExp = oldRow.expires_at ? Date.parse(oldRow.expires_at) : Infinity;
            const cappedExp = new Date(Math.min(existingExp, overlapCap)).toISOString();
            const oldRenameTo = buildRotatingName(oldRow.device_name);

            mobile.deviceRepo.rotate({
                oldId: winState.deviceId,
                oldRenameTo,
                oldCappedExpiresAt: cappedExp,
                newRow: {
                    id: deviceId,
                    deviceName: deviceNameToStore,
                    tokenHash: hash,
                    tokenPrefix: prefix,
                    scopes,
                    expiresAt,
                },
            });
            deps.audit.log("operator", "mobile.rotation_completed", deviceId, {
                previous_device_id: winState.deviceId,
                token_prefix: prefix,
                ttl_days: ttlDays,
                overlap_days: overlapDays,
            });
        }

        mobile.pairingWindow.close();

        res.json({
            token,
            deviceId,
            deviceName: deviceNameToStore,
            scopes,
            expiresAt,
        });
    });

    return router;
}

/**
 * Mark a rotated device row with a suffix so the unique-active-name partial
 * index frees up the original name for the new row. The admin UI can strip
 * the suffix when listing; it is also a handy visual signal during overlap.
 */
function buildRotatingName(original: string): string {
    const suffix = " (rotating)";
    if (original.endsWith(suffix)) return original;
    // Respect the 80-char name length by truncating if needed.
    const max = 80 - suffix.length;
    return original.length > max ? original.slice(0, max) + suffix : original + suffix;
}
