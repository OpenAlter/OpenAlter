// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — requireScope()
 */

import { describe, it, expect, vi } from "vitest";
import { requireScope, hasScope, type AuthContext } from "../../../src/server/auth/scope_middleware.js";
import type { Request, Response, NextFunction } from "express";

function run(ctx: AuthContext | undefined, scopes: Parameters<typeof requireScope>) {
    const req = { auth: ctx } as unknown as Request;
    const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as unknown as NextFunction;
    requireScope(...scopes)(req, res, next);
    return { res, next };
}

describe("requireScope", () => {
    it("admin wildcard '*' matches any requested scope", () => {
        const { next, res } = run({ kind: "admin", scopes: ["*"] }, ["mobile:read"]);
        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
    });

    it("mobile token with matching scope is allowed", () => {
        const { next } = run(
            { kind: "mobile", deviceId: "d", deviceName: "iPhone", tokenPrefix: "p", scopes: ["mobile:read"], expiresAt: null },
            ["mobile:read"],
        );
        expect(next).toHaveBeenCalled();
    });

    it("mobile token without matching scope → 403", () => {
        const { res, next } = run(
            { kind: "mobile", deviceId: "d", deviceName: "iPhone", tokenPrefix: "p", scopes: ["mobile:read"], expiresAt: null },
            ["admin"],
        );
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("requireScope with multiple allowed scopes — any match passes", () => {
        const { next } = run(
            { kind: "mobile", deviceId: "d", deviceName: "iPhone", tokenPrefix: "p", scopes: ["mobile:rescue"], expiresAt: null },
            ["admin", "mobile:read", "mobile:rescue"],
        );
        expect(next).toHaveBeenCalled();
    });

    it("missing auth context → 401 (not 403)", () => {
        const { res, next } = run(undefined, ["admin"]);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
    });

    it("hasScope utility — admin wildcard overrides everything", () => {
        expect(hasScope({ kind: "admin", scopes: ["*"] }, ["mobile:feedback"])).toBe(true);
    });

    it("hasScope utility — mobile:read does NOT grant mobile:feedback", () => {
        expect(
            hasScope(
                {
                    kind: "mobile",
                    deviceId: "d",
                    deviceName: "i",
                    tokenPrefix: "p",
                    scopes: ["mobile:read"],
                    expiresAt: null,
                },
                ["mobile:feedback"],
            ),
        ).toBe(false);
    });
});
