// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: mobile meta routes.
 *
 * GET /api/v1/mobile/ping         — full device status + current feedVersion.
 * GET /api/v1/mobile/feed_version — minimal variant for background refresh.
 *
 * IMPORTANT: neither endpoint ever returns `rotationCode`. The code travels
 * strictly out-of-band (admin tells the user). See plan §6.
 */

import { Router, type Request, type Response } from "express";
import { requireScope } from "../auth/scope_middleware.js";
import { ApiError } from "../errors.js";
import { getFeedVersion } from "../../utils/feed_version.js";
import type { RouteDependencies } from "./types.js";

export function mobileMetaRouter(deps: RouteDependencies): Router {
    const router = Router();

    router.get(
        "/feed_version",
        requireScope("admin", "mobile:read"),
        (_req: Request, res: Response) => {
            res.json({ feedVersion: getFeedVersion(deps.db) });
        },
    );

    router.get(
        "/ping",
        requireScope("admin", "mobile:read"),
        (req: Request, res: Response) => {
            // For admin tokens, return a minimal shape — admins use the
            // dashboard API for device management and don't need per-device
            // rotation flags here.
            if (req.auth?.kind === "admin") {
                res.json({
                    kind: "admin",
                    serverTime: new Date().toISOString(),
                    feedVersion: getFeedVersion(deps.db),
                });
                return;
            }

            if (req.auth?.kind !== "mobile") {
                throw ApiError.unauthorized("Mobile auth required");
            }

            const row = deps.mobile?.deviceRepo.get(req.auth.deviceId);
            if (!row) {
                throw ApiError.unauthorized("Device no longer exists");
            }

            res.json({
                deviceId: row.id,
                deviceName: row.device_name,
                scopes: req.auth.scopes,
                serverTime: new Date().toISOString(),
                feedVersion: getFeedVersion(deps.db),
                expiresAt: row.expires_at,
                // NEVER include rotation_code — out-of-band delivery only.
                rotationPending: row.rotation_pending === 1,
            });
        },
    );

    // GET /self-check — admin-only reachability probe. HTTP-GETs /health on
    // the configured mobile listener (tailscale_interface_ip:port) from the
    // server process. Mirrors what a phone on the tailnet sees: same IP, same
    // routing path. Short timeout (3 s) so a misconfigured IP returns quickly.
    router.get(
        "/self-check",
        requireScope("admin"),
        async (_req: Request, res: Response) => {
            const cfg = deps.mobile?.config;
            if (!cfg) {
                res.json({ ok: false, reason: "mobile_disabled" });
                return;
            }
            const address = `${cfg.tailscale_interface_ip}:${cfg.port}`;
            const url = `http://${address}/health`;
            const started = Date.now();
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 3000);
            try {
                const resp = await fetch(url, { signal: ac.signal });
                const latencyMs = Date.now() - started;
                if (!resp.ok) {
                    res.json({
                        ok: false,
                        reason: "http_error",
                        status: resp.status,
                        address,
                        latencyMs,
                        probedAt: new Date().toISOString(),
                    });
                    return;
                }
                res.json({
                    ok: true,
                    address,
                    latencyMs,
                    probedAt: new Date().toISOString(),
                });
            } catch (err) {
                const latencyMs = Date.now() - started;
                const message = err instanceof Error ? err.message : String(err);
                const reason = ac.signal.aborted ? "timeout" : "connect_error";
                res.json({
                    ok: false,
                    reason,
                    error: message,
                    address,
                    latencyMs,
                    probedAt: new Date().toISOString(),
                });
            } finally {
                clearTimeout(timer);
            }
        },
    );

    return router;
}
