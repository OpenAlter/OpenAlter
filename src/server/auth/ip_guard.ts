// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: mobile IP allowlist.
 *
 * Mobile paths only accept sockets from loopback (127.0.0.0/8, ::1) or the
 * Tailscale CGNAT range (100.64.0.0/10). Uses `req.socket.remoteAddress` —
 * NOT `req.ip` — because `trust proxy: 1` is set in app.ts (see src/server/app.ts)
 * which makes `req.ip` honor `X-Forwarded-For` and is therefore spoofable.
 *
 * Audit-logs rejections with both `req.ip` (claimed) and
 * `socket.remoteAddress` (actual) so reviewers can detect forged XFF attempts.
 */

import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { AuditLogger } from "../../storage/audit_logger.js";

function isLoopback(ip: string): boolean {
    return (
        ip === "127.0.0.1"
        || ip === "::1"
        || ip === "::ffff:127.0.0.1"
        || ip.startsWith("127.")
        || ip.startsWith("::ffff:127.")
    );
}

function isTailscaleCGNAT(ip: string): boolean {
    // Strip v6-mapped prefix if present
    const plain = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(plain);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 100 && b >= 64 && b <= 127;
}

export function isAllowedMobilePeer(ip: string | undefined | null): boolean {
    if (!ip) return false;
    return isLoopback(ip) || isTailscaleCGNAT(ip);
}

export function createMobileIpGuard(audit: AuditLogger): RequestHandler {
    return (req: Request, res: Response, next: NextFunction): void => {
        // Admin-scoped (dashboard) requests bypass the IP guard — they are
        // gated by the stronger admin token check. The guard's job is to
        // constrain *mobile* tokens and unauthenticated /pair submissions
        // to the mobile network.
        if (req.auth?.kind === "admin") {
            next();
            return;
        }
        const socketIp = req.socket.remoteAddress ?? null;
        if (!isAllowedMobilePeer(socketIp)) {
            audit.log("system", "mobile.ip_guard_reject", req.path, {
                claimed_ip: req.ip,
                socket_ip: socketIp,
            });
            res.status(403).json({ error: "FORBIDDEN", message: "Source IP not allowed" });
            return;
        }
        next();
    };
}
