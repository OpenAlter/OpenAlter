// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 + Shell 15 — Two-kind Bearer Token Auth
 *
 * Two token kinds share the same Authorization header:
 *  - Admin: the single plaintext token from config/operator.yaml
 *    (`server.api_token`). Compared with timingSafeEqual. Scope `*`.
 *  - Mobile: per-device token issued via Variant-B pairing, verified with
 *    bcrypt. Scopes are a subset of `mobile:*`. See docs/mobile.md.
 *
 * Key flows in order:
 *   1. Skip `/health` and non-`/api` paths.
 *   2. Extract bearer.
 *   3. timingSafeEqual vs admin — done if match.
 *   4. sha256(token) → cache lookup (joins in-flight bcrypt promises).
 *   5. On miss: token_prefix lookup. Row found → bcrypt. No row → dummy
 *      bcrypt against a fixed placeholder hash (equalizes timing).
 *
 * The dummy-bcrypt path is intentional: without it, "prefix miss" (fast DB
 * lookup + no bcrypt) versus "prefix hit with wrong token" (DB lookup +
 * bcrypt) leaks which prefixes exist. Timing becomes a binary oracle over
 * the 2^48-space of prefixes.
 */

import { timingSafeEqual } from "node:crypto";
import bcrypt from "bcrypt";
import type { Request, Response, NextFunction } from "express";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { DeviceRepo } from "./auth/device_repo.js";
import {
    TokenCache,
    hashToken,
    type CachedAuth,
} from "./auth/token_cache.js";
import type { Scope } from "./auth/scope_middleware.js";

// Pre-computed placeholder bcrypt hash for the no-row-found dummy path.
// Generated once from a random 32-byte token at cost 12 — we only need a
// structurally valid hash whose verify time matches the live cost.
// "Not a real token" literal is never used; compare is against random bytes.
const DUMMY_HASH =
    "$2b$12$hKE80INz9A1kzHsMWSo5k./3bfHtQnnwm92Ec1exVIy1mwFvypie6";

const DUMMY_TOKEN = "not-a-real-token-used-only-for-timing-equalization";

export interface MobileAuthDeps {
    deviceRepo: DeviceRepo;
    tokenCache: TokenCache;
}

export interface AuthMiddlewareOptions {
    expectedToken: string;
    audit: AuditLogger;
    /** Shell 15: when present, mobile tokens are accepted in addition to admin. */
    mobile?: MobileAuthDeps;
}

/**
 * Bearer token auth middleware factory. Admin-only when `mobile` is omitted
 * (same behavior as Shell 3). Two-kind when `mobile` is provided.
 */
export function authMiddleware(
    expectedTokenOrOpts: string | AuthMiddlewareOptions,
    auditArg?: AuditLogger,
): (req: Request, res: Response, next: NextFunction) => void {
    const opts: AuthMiddlewareOptions =
        typeof expectedTokenOrOpts === "string"
            ? { expectedToken: expectedTokenOrOpts, audit: auditArg! }
            : expectedTokenOrOpts;

    const expectedBuffer = Buffer.from(opts.expectedToken, "utf-8");
    const { audit, mobile } = opts;

    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        // Only protect API routes — health, dashboard, and static assets are public.
        if (req.path === "/health" || !req.path.startsWith("/api")) {
            next();
            return;
        }
        // Shell 15: /api/v1/pair is intentionally unauthenticated. Its
        // protections are the IP guard, per-IP rate limiter, and the
        // pairingWindow.isActive() gate in the handler. If no window is open
        // the route replies 404 to hide its existence.
        if (req.path === "/api/v1/pair" || req.path.startsWith("/api/v1/pair/")) {
            next();
            return;
        }

        const header = req.headers.authorization;

        if (!header || !header.startsWith("Bearer ")) {
            audit.log("system", "api_auth_failure", req.path, {
                ip: req.ip,
                reason: "missing_token",
            });
            res.status(401).json({
                error: "UNAUTHORIZED",
                message: "Missing Bearer token. Provide Authorization: Bearer <token> header.",
            });
            return;
        }

        const providedToken = header.slice(7);
        const providedBuffer = Buffer.from(providedToken, "utf-8");

        // Admin path — constant-time compare against the operator token.
        const isAdmin =
            expectedBuffer.length === providedBuffer.length
            && expectedBuffer.length > 0
            && timingSafeEqual(expectedBuffer, providedBuffer);

        if (isAdmin) {
            req.auth = { kind: "admin", scopes: ["*"] };
            next();
            return;
        }

        // No mobile support? Reject like Shell 3.
        if (!mobile) {
            audit.log("system", "api_auth_failure", req.path, {
                ip: req.ip,
                reason: "invalid_token",
            });
            res.status(401).json({ error: "UNAUTHORIZED", message: "Invalid token." });
            return;
        }

        const cacheKey = hashToken(providedToken);
        const cached = mobile.tokenCache.get(cacheKey);

        if (cached) {
            const resolved = cached instanceof Promise ? await cached : cached;
            if (resolved) {
                attachMobile(req, resolved);
                next();
                return;
            }
            // Fall through to revalidate — stale entry removed by cache.get.
        }

        const prefix = providedToken.slice(0, 8);
        const row = mobile.deviceRepo.findActiveByPrefix(prefix);

        if (!row) {
            // Dummy compare to equalize timing with the hash-miss path.
            // Result is ignored; we always 401 after this.
            try {
                await bcrypt.compare(DUMMY_TOKEN, DUMMY_HASH);
            } catch {
                /* placeholder hash is fixed — a runtime error here is
                   platform-level and not worth treating specially. */
            }
            audit.log("system", "api_auth_failure", req.path, {
                ip: req.ip,
                reason: "invalid_token",
                prefix,
            });
            res.status(401).json({ error: "UNAUTHORIZED", message: "Invalid token." });
            return;
        }

        const scopes = parseScopes(row.scopes_json);
        const bcryptPromise: Promise<CachedAuth | null> = bcrypt
            .compare(providedToken, row.token_hash)
            .then((ok) =>
                ok
                    ? {
                          deviceId: row.id,
                          deviceName: row.device_name,
                          tokenPrefix: row.token_prefix,
                          scopes,
                          expiresAt: row.expires_at,
                      }
                    : null,
            );

        // Register BEFORE awaiting so parallel requests join the same promise.
        mobile.tokenCache.setPending(cacheKey, row.id, bcryptPromise);

        const auth = await bcryptPromise;

        if (!auth) {
            audit.log("system", "api_auth_failure", req.path, {
                ip: req.ip,
                reason: "invalid_token",
                prefix,
            });
            res.status(401).json({ error: "UNAUTHORIZED", message: "Invalid token." });
            return;
        }

        // Fire-and-forget — touch is a best-effort UX signal, not a correctness guard.
        try {
            mobile.deviceRepo.touchLastUsed(auth.deviceId);
        } catch (err) {
            // Swallow; touch failure must not 500 a valid auth.
            audit.log("system", "mobile.touch_failed", auth.deviceId, {
                error: err instanceof Error ? err.message : String(err),
            });
        }

        attachMobile(req, auth);
        next();
    };
}

function attachMobile(req: Request, auth: CachedAuth): void {
    req.auth = {
        kind: "mobile",
        deviceId: auth.deviceId,
        deviceName: auth.deviceName,
        tokenPrefix: auth.tokenPrefix,
        scopes: auth.scopes,
        expiresAt: auth.expiresAt,
    };
}

function parseScopes(json: string): Scope[] {
    try {
        const parsed = JSON.parse(json);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((s): s is Scope => typeof s === "string") as Scope[];
    } catch {
        return [];
    }
}
