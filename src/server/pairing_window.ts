// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: server-side pairing window singleton.
 *
 * Exactly one window is active at a time (initial pair OR rotate). Second
 * attempt returns EBUSY — we never silently replace, since that opens a race
 * where an attacker who knows admin is about to pair could preempt with their
 * own code.
 *
 * The window lives in-memory only. A process restart closes any open window —
 * this is a feature: if admin opens a rotation and never delivers the code
 * out-of-band, a restart cleanly invalidates it.
 */

import { randomInt, timingSafeEqual } from "node:crypto";

export type PairingMode = "new" | "rotate";

export interface PairingWindowState {
    mode: PairingMode;
    code: string; // 6-digit numeric
    attemptsRemaining: number;
    opensAt: number; // epoch ms
    expiresAt: number; // epoch ms
    ttlDays: number;
    overlapDays?: number;
    // For "new"
    deviceName?: string;
    // For "rotate"
    deviceId?: string;
    previousScopes?: string[];
    previousExpiresAt?: string | null;
}

export interface OpenNewOptions {
    mode: "new";
    deviceName: string;
    ttlDays: number;
    windowMinutes: number;
}

export interface OpenRotateOptions {
    mode: "rotate";
    deviceId: string;
    previousScopes: string[];
    previousExpiresAt: string | null;
    ttlDays: number;
    overlapDays: number;
    windowMinutes: number;
}

export class PairingWindow {
    private state: PairingWindowState | null = null;
    private readonly maxAttempts = 5;
    private readonly now: () => number;
    private timer: NodeJS.Timeout | null = null;

    constructor(opts: { now?: () => number } = {}) {
        this.now = opts.now ?? Date.now;
    }

    private generateCode(): string {
        // 000000..999999, zero-padded.
        return randomInt(0, 1_000_000).toString().padStart(6, "0");
    }

    isActive(): boolean {
        if (!this.state) return false;
        if (this.state.expiresAt <= this.now()) {
            this.close();
            return false;
        }
        return true;
    }

    /** Returns remaining seconds or 0 if inactive. */
    secondsRemaining(): number {
        if (!this.isActive()) return 0;
        return Math.max(0, Math.ceil((this.state!.expiresAt - this.now()) / 1000));
    }

    snapshot(): Readonly<PairingWindowState> | null {
        return this.isActive() ? { ...this.state! } : null;
    }

    openNew(opts: OpenNewOptions): { code: string; expiresAt: string } {
        if (this.isActive()) throw new PairingWindowBusyError(this.secondsRemaining());
        const code = this.generateCode();
        const opensAt = this.now();
        const expiresAt = opensAt + opts.windowMinutes * 60_000;
        this.state = {
            mode: "new",
            code,
            attemptsRemaining: this.maxAttempts,
            opensAt,
            expiresAt,
            ttlDays: opts.ttlDays,
            deviceName: opts.deviceName,
        };
        this.scheduleAutoClose(expiresAt);
        return { code, expiresAt: new Date(expiresAt).toISOString() };
    }

    openRotate(opts: OpenRotateOptions): { code: string; expiresAt: string } {
        if (this.isActive()) throw new PairingWindowBusyError(this.secondsRemaining());
        const code = this.generateCode();
        const opensAt = this.now();
        const expiresAt = opensAt + opts.windowMinutes * 60_000;
        this.state = {
            mode: "rotate",
            code,
            attemptsRemaining: this.maxAttempts,
            opensAt,
            expiresAt,
            ttlDays: opts.ttlDays,
            overlapDays: opts.overlapDays,
            deviceId: opts.deviceId,
            previousScopes: opts.previousScopes,
            previousExpiresAt: opts.previousExpiresAt,
        };
        this.scheduleAutoClose(expiresAt);
        return { code, expiresAt: new Date(expiresAt).toISOString() };
    }

    /**
     * Try to redeem a code. Returns the window state on success (caller then
     * closes the window after issuing the token). On wrong code, decrements
     * attempts; when exhausted, closes the window.
     */
    verify(code: string): { ok: true; state: PairingWindowState } | { ok: false; reason: "not_active" | "bad_code" | "exhausted" } {
        if (!this.isActive()) return { ok: false, reason: "not_active" };
        const s = this.state!;
        const a = Buffer.from(s.code);
        const b = Buffer.from(code);
        const match = a.length === b.length && timingSafeEqual(a, b);
        if (!match) {
            s.attemptsRemaining -= 1;
            if (s.attemptsRemaining <= 0) {
                this.close();
                return { ok: false, reason: "exhausted" };
            }
            return { ok: false, reason: "bad_code" };
        }
        return { ok: true, state: { ...s } };
    }

    close(): void {
        this.state = null;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private scheduleAutoClose(expiresAt: number): void {
        if (this.timer) clearTimeout(this.timer);
        const delay = Math.max(0, expiresAt - this.now());
        this.timer = setTimeout(() => this.close(), delay);
        // Don't keep the event loop alive just for a 5-min pairing window.
        if (typeof this.timer.unref === "function") this.timer.unref();
    }
}

export class PairingWindowBusyError extends Error {
    public readonly expiresIn: number;
    constructor(expiresIn: number) {
        super("Pairing window already active");
        this.name = "PairingWindowBusyError";
        this.expiresIn = expiresIn;
    }
}
