// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — PairingWindow singleton
 */

import { describe, it, expect } from "vitest";
import { PairingWindow, PairingWindowBusyError } from "../../src/server/pairing_window.js";

describe("PairingWindow", () => {
    it("openNew returns a 6-digit code and future expiresAt", () => {
        const w = new PairingWindow();
        const { code, expiresAt } = w.openNew({
            mode: "new", deviceName: "iPhone", ttlDays: 90, windowMinutes: 5,
        });
        expect(code).toMatch(/^\d{6}$/);
        expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
        expect(w.isActive()).toBe(true);
    });

    it("second openNew while active throws EBUSY — first window not replaced", () => {
        const w = new PairingWindow();
        const { code: c1 } = w.openNew({ mode: "new", deviceName: "a", ttlDays: 90, windowMinutes: 5 });
        expect(() =>
            w.openNew({ mode: "new", deviceName: "b", ttlDays: 90, windowMinutes: 5 }),
        ).toThrow(PairingWindowBusyError);
        // First code still redeems
        expect(w.verify(c1).ok).toBe(true);
    });

    it("verify with correct code returns ok=true", () => {
        const w = new PairingWindow();
        const { code } = w.openNew({ mode: "new", deviceName: "a", ttlDays: 90, windowMinutes: 5 });
        const v = w.verify(code);
        expect(v.ok).toBe(true);
    });

    it("verify with wrong code decrements attempts; exhausted closes window", () => {
        const w = new PairingWindow();
        w.openNew({ mode: "new", deviceName: "a", ttlDays: 90, windowMinutes: 5 });
        for (let i = 0; i < 4; i++) {
            const r = w.verify("000000");
            expect(r).toEqual({ ok: false, reason: "bad_code" });
        }
        // 5th wrong attempt exhausts
        const last = w.verify("000000");
        expect(last).toEqual({ ok: false, reason: "exhausted" });
        expect(w.isActive()).toBe(false);
    });

    it("verify with no active window → not_active", () => {
        const w = new PairingWindow();
        expect(w.verify("123456")).toEqual({ ok: false, reason: "not_active" });
    });

    it("expired window — isActive returns false and auto-closes", () => {
        let t = 1_000;
        const w = new PairingWindow({ now: () => t });
        w.openNew({ mode: "new", deviceName: "a", ttlDays: 90, windowMinutes: 1 });
        expect(w.isActive()).toBe(true);
        t += 60_001;
        expect(w.isActive()).toBe(false);
        expect(w.snapshot()).toBeNull();
    });

    it("close() clears state and is idempotent", () => {
        const w = new PairingWindow();
        w.openNew({ mode: "new", deviceName: "a", ttlDays: 90, windowMinutes: 5 });
        w.close();
        expect(w.isActive()).toBe(false);
        w.close(); // idempotent
        expect(w.isActive()).toBe(false);
    });

    it("openRotate preserves previousScopes / previousExpiresAt in snapshot", () => {
        const w = new PairingWindow();
        w.openRotate({
            mode: "rotate",
            deviceId: "dev-42",
            previousScopes: ["mobile:read", "mobile:feedback"],
            previousExpiresAt: "2026-07-01T00:00:00.000Z",
            ttlDays: 90,
            overlapDays: 7,
            windowMinutes: 5,
        });
        const snap = w.snapshot();
        expect(snap?.deviceId).toBe("dev-42");
        expect(snap?.previousScopes).toEqual(["mobile:read", "mobile:feedback"]);
        expect(snap?.previousExpiresAt).toBe("2026-07-01T00:00:00.000Z");
    });
});
