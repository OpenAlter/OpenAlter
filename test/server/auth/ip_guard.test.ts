// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — mobile IP guard
 *
 * Allows loopback + Tailscale CGNAT (100.64.0.0/10); rejects everything else.
 * MUST use socket.remoteAddress, not req.ip (which honors XFF when trust
 * proxy is enabled).
 */

import { describe, it, expect, vi } from "vitest";
import { createMobileIpGuard, isAllowedMobilePeer } from "../../../src/server/auth/ip_guard.js";
import type { Request, Response, NextFunction } from "express";
import type { AuditLogger } from "../../../src/storage/audit_logger.js";

function run(socketIp: string | undefined, claimedIp = "1.2.3.4") {
    const audit = { log: vi.fn() } as unknown as AuditLogger;
    const req = {
        path: "/api/v1/mobile/ping",
        ip: claimedIp,
        socket: { remoteAddress: socketIp },
    } as unknown as Request;
    const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
    } as unknown as Response;
    const next = vi.fn() as unknown as NextFunction;
    createMobileIpGuard(audit)(req, res, next);
    return { audit, res, next };
}

describe("mobileIpGuard", () => {
    it("allows 127.0.0.1", () => {
        const { next, res } = run("127.0.0.1");
        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
    });

    it("allows ::1", () => {
        const { next } = run("::1");
        expect(next).toHaveBeenCalled();
    });

    it("allows IPv4-mapped loopback ::ffff:127.0.0.1", () => {
        const { next } = run("::ffff:127.0.0.1");
        expect(next).toHaveBeenCalled();
    });

    it("allows 100.64.x.x (Tailscale CGNAT low)", () => {
        const { next } = run("100.64.0.1");
        expect(next).toHaveBeenCalled();
    });

    it("allows 100.127.x.x (Tailscale CGNAT high)", () => {
        const { next } = run("100.127.255.255");
        expect(next).toHaveBeenCalled();
    });

    it("rejects 100.63.x.x (one below CGNAT range)", () => {
        const { res, next } = run("100.63.255.255");
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("rejects 100.128.x.x (one above CGNAT range)", () => {
        const { res, next } = run("100.128.0.0");
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("rejects public IP 203.0.113.5", () => {
        const { res, next, audit } = run("203.0.113.5");
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
        expect(audit.log).toHaveBeenCalled();
    });

    it("forged XFF does NOT bypass — socket.remoteAddress is public, claimed ip is CGNAT", () => {
        const { res, next } = run("203.0.113.5", "100.64.1.1");
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("audit logs both socket_ip and claimed_ip on rejection", () => {
        const { audit } = run("203.0.113.5", "100.64.1.1");
        const log = audit.log as ReturnType<typeof vi.fn>;
        expect(log).toHaveBeenCalledWith(
            "system",
            "mobile.ip_guard_reject",
            "/api/v1/mobile/ping",
            expect.objectContaining({ claimed_ip: "100.64.1.1", socket_ip: "203.0.113.5" }),
        );
    });

    it("missing socket.remoteAddress → rejected", () => {
        const { next, res } = run(undefined);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("isAllowedMobilePeer — raw API", () => {
        expect(isAllowedMobilePeer("127.0.0.1")).toBe(true);
        expect(isAllowedMobilePeer("100.100.1.1")).toBe(true);
        expect(isAllowedMobilePeer("8.8.8.8")).toBe(false);
        expect(isAllowedMobilePeer(null)).toBe(false);
        expect(isAllowedMobilePeer(undefined)).toBe(false);
    });
});
