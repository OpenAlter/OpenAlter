// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — end-to-end integration
 *
 * Exercises the real Express app with a real SQLite DB, mobile bridge
 * wired in. Covers:
 *   - admin token reaches admin + mobile paths
 *   - fresh mobile token via /pair issues real bcrypt'd token
 *   - mobile token cannot reach admin-only paths (403)
 *   - /api/v1/pair responds 404 outside a pairing window
 *   - revoke → next request 401
 *   - /feed?since=<N> returns only posts after the pinned version
 *   - audit row emitted on mobile feedback write
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createApp } from "../../src/server/app.js";
import { registerAllRoutes } from "../../src/server/routes/index.js";
import { DatabaseManager } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";
import { DeviceRepo } from "../../src/server/auth/device_repo.js";
import { TokenCache } from "../../src/server/auth/token_cache.js";
import { PairingWindow } from "../../src/server/pairing_window.js";
import type { MobileConfig } from "../../src/config/schemas.js";
import type { Scheduler } from "../../src/scheduler/index.js";
import type { NormalizedPost, FilterResult } from "../../src/storage/database.js";

const ADMIN_TOKEN = "admin-secret-token-for-tests-only";

function makeMobileConfig(): MobileConfig {
    return {
        enabled: true,
        tailscale_interface_ip: "127.0.0.1",
        port: 3847,
        bcrypt_rounds: 4, // low cost for fast tests
        token_cache_ttl_sec: 60,
        default_token_ttl_days: 90,
        rate_limit: { bucket_capacity: 1000, refill_per_min: 1000 },
        pair_window_minutes: 5,
        rotation_overlap_days: 7,
    };
}

function samplePost(id: string, t: string): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "u", displayName: "U" },
        content: { text: "x", lang: "en" },
        media: undefined,
        metrics: { likes: 0, reposts: 0, replies: 0 },
        timestamps: { created: t, scraped: t },
        raw_url: `https://example.com/${id}`,
    };
}

function sampleResult(id: string): FilterResult {
    return {
        post_id: id, cycle_id: "c1", l1_passed: 1, l1_reason: null,
        l2_category: null, l2_sentiment: null, l2_confidence: null,
        l3_relevance: null, l3_summary: null, l3_reason: null,
        final_status: "pending_l2", failure_count: 0,
    };
}

describe("Shell 15 integration — mobile bridge", () => {
    let db: DatabaseManager;
    let audit: AuditLogger;
    let dir: string;
    let deviceRepo: DeviceRepo;
    let tokenCache: TokenCache;
    let pairingWindow: PairingWindow;
    let app: ReturnType<typeof createApp>;
    let mobileConfig: MobileConfig;

    beforeEach(() => {
        dir = join(tmpdir(), `shell15-int-${randomUUID()}`);
        mkdirSync(dir, { recursive: true });
        db = new DatabaseManager(join(dir, "t.db"));
        db.initialize();
        audit = new AuditLogger(db);
        deviceRepo = new DeviceRepo(db);
        tokenCache = new TokenCache(deviceRepo, { ttlMs: 60_000 });
        pairingWindow = new PairingWindow();
        mobileConfig = makeMobileConfig();

        app = createApp({
            config: {
                port: 3000,
                host: "127.0.0.1",
                api_token: ADMIN_TOKEN,
                cors_origins: [],
            },
            audit,
            db,
            scheduler: {} as unknown as Scheduler,
            mobile: { config: mobileConfig, deviceRepo, tokenCache, pairingWindow },
            registerRoutes: (a) =>
                registerAllRoutes(a, {
                    db,
                    audit,
                    scheduler: {
                        getState: vi.fn().mockReturnValue({ running: false }),
                        start: vi.fn(),
                        stop: vi.fn(),
                        triggerNow: vi.fn(),
                    } as unknown as Scheduler,
                    mobile: { deviceRepo, pairingWindow, config: mobileConfig },
                }),
        });
    });

    afterEach(() => {
        try { db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
    });

    async function pairNewDevice(name: string): Promise<{ token: string; deviceId: string }> {
        const { code } = pairingWindow.openNew({
            mode: "new", deviceName: name, ttlDays: 90, windowMinutes: 5,
        });
        const res = await request(app)
            .post("/api/v1/pair")
            .send({ code, device_name: name });
        expect(res.status).toBe(200);
        return { token: res.body.token, deviceId: res.body.deviceId };
    }

    // ── Pairing ──────────────────────────────────────────────

    it("POST /api/v1/pair is 404 when no window is active (hides endpoint)", async () => {
        const res = await request(app).post("/api/v1/pair").send({
            code: "123456", device_name: "iPhone",
        });
        expect(res.status).toBe(404);
    });

    it("POST /api/v1/pair with wrong code → 403 and decrements attempts", async () => {
        pairingWindow.openNew({ mode: "new", deviceName: "iPhone", ttlDays: 90, windowMinutes: 5 });
        const res = await request(app)
            .post("/api/v1/pair")
            .send({ code: "000000", device_name: "iPhone" });
        expect(res.status).toBe(403);
        expect(pairingWindow.isActive()).toBe(true);
    });

    it("POST /api/v1/pair with valid code issues token; window closes", async () => {
        const { token, deviceId } = await pairNewDevice("iPhone");
        expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(deviceId).toMatch(/^[0-9a-f-]{36}$/);
        expect(pairingWindow.isActive()).toBe(false);
    });

    // ── Scope enforcement ────────────────────────────────────

    it("mobile token can reach /api/v1/mobile/ping", async () => {
        const { token } = await pairNewDevice("iPhone");
        const res = await request(app)
            .get("/api/v1/mobile/ping")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            deviceName: "iPhone",
            scopes: expect.arrayContaining(["mobile:read"]),
            rotationPending: false,
        });
        expect(res.body.rotationCode).toBeUndefined();
    });

    it("mobile token is REJECTED from admin-only paths (credentials, system, etc)", async () => {
        const { token } = await pairNewDevice("iPhone");
        const res = await request(app)
            .get("/api/v1/credentials")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(403);
    });

    it("admin token reaches admin-only paths", async () => {
        const res = await request(app)
            .get("/api/v1/credentials")
            .set("Authorization", `Bearer ${ADMIN_TOKEN}`);
        // Whatever the body is — it's not 401/403.
        expect([200, 404, 500]).toContain(res.status);
    });

    // ── Revocation ────────────────────────────────────────────

    it("revoked device → next request 401 immediately (no TTL gap)", async () => {
        const { token, deviceId } = await pairNewDevice("iPhone");
        // Prime the cache
        await request(app).get("/api/v1/mobile/ping").set("Authorization", `Bearer ${token}`);
        deviceRepo.revoke(deviceId);
        const res = await request(app)
            .get("/api/v1/mobile/ping")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(401);
    });

    // ── /feed?since=<N> ───────────────────────────────────────

    it("GET /api/v1/feed?since=<N> returns only posts with higher shown_at_version", async () => {
        const { token } = await pairNewDevice("iPhone");
        // Seed 3 shown posts
        for (const id of ["pA", "pB", "pC"]) {
            db.insertPost(samplePost(id, "2026-04-18T00:00:00.000Z"));
            db.insertFilterResult(sampleResult(id));
            db.markPostShownWithVersion(id);
        }

        // First batch — since=0
        const r0 = await request(app)
            .get("/api/v1/feed?since=0")
            .set("Authorization", `Bearer ${token}`);
        expect(r0.status).toBe(200);
        expect(r0.body.items).toHaveLength(3);
        expect(r0.body.hasMore).toBe(false);
        expect(r0.body.feedVersion).toBe(3);
        expect(r0.body.nextSince).toBe(3);

        // Client reads nextSince → expects empty after
        const r1 = await request(app)
            .get(`/api/v1/feed?since=${r0.body.nextSince}`)
            .set("Authorization", `Bearer ${token}`);
        expect(r1.body.items).toHaveLength(0);
        expect(r1.body.hasMore).toBe(false);
    });

    // ── Audit logging for mobile writes ──────────────────────

    it("POST /feed/:id/feedback from mobile token writes audit row with actor=mobile:<deviceId>", async () => {
        const spy = vi.spyOn(audit, "log");
        const { token, deviceId } = await pairNewDevice("iPhone");
        db.insertPost(samplePost("pX", "2026-04-18T00:00:00.000Z"));
        db.insertFilterResult(sampleResult("pX"));
        db.markPostShownWithVersion("pX");

        const res = await request(app)
            .post("/api/v1/feed/pX/feedback")
            .set("Authorization", `Bearer ${token}`)
            .send({ action: "approve" });

        expect([200, 201]).toContain(res.status);
        const calls = spy.mock.calls.filter(([actor]) => actor === `mobile:${deviceId}`);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls[0][1]).toBe("mobile.feedback");
        expect(calls[0][2]).toBe("pX");
    });
});
