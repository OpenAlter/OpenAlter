// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: scope-based authorization middleware.
 *
 * `authMiddleware` attaches `req.auth = { kind: "admin" | "mobile", scopes, ... }`.
 * `requireScope("admin", "mobile:read", ...)` asserts the request holds at
 * least one of the allowed scopes. `"*"` on the token is the admin wildcard
 * and matches any scope.
 */

import type { Request, Response, NextFunction, RequestHandler } from "express";

export type Scope =
    | "*"
    | "admin"
    | "mobile:read"
    | "mobile:feedback"
    | "mobile:rescue";

export interface AdminAuthContext {
    kind: "admin";
    scopes: ["*"];
}

export interface MobileAuthContext {
    kind: "mobile";
    deviceId: string;
    deviceName: string;
    tokenPrefix: string;
    scopes: Scope[];
    expiresAt: string | null;
}

export type AuthContext = AdminAuthContext | MobileAuthContext;

declare module "express-serve-static-core" {
    interface Request {
        auth?: AuthContext;
    }
}

export function hasScope(ctx: AuthContext | undefined, allowed: readonly Scope[]): boolean {
    if (!ctx) return false;
    const scopes: readonly Scope[] = ctx.scopes;
    if (scopes.includes("*")) return true;
    for (const s of allowed) {
        if (scopes.includes(s)) return true;
    }
    return false;
}

export function requireScope(...allowed: Scope[]): RequestHandler {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.auth) {
            res.status(401).json({ error: "UNAUTHORIZED", message: "Authentication required" });
            return;
        }
        if (!hasScope(req.auth, allowed)) {
            res.status(403).json({
                error: "FORBIDDEN",
                message: `Required scope: ${allowed.join(" | ")}`,
            });
            return;
        }
        next();
    };
}
