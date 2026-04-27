// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — mobile_devices + feed_version storage layer
 *
 * Covers plan §2 invariants that the v1 auth & sync paths depend on:
 *  - findActiveByPrefix filters revoked AND expired
 *  - unique partial index on device_name WHERE revoked_at IS NULL
 *  - markPostShownWithVersion: counter + shown_at_version advance atomically
 *  - getShownPostsSince: strictly monotonic, no gaps, no dupes
 *  - rotateMobileDevice: rename/cap/insert all in one transaction
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type { NormalizedPost, FilterResult } from "../../src/storage/database.js";

function makeDb() {
    const dir = join(tmpdir(), `shell15-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseManager(join(dir, "t.db"));
    db.initialize();
    return { db, dir };
}

function samplePost(id: string): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "u", displayName: "U" },
        content: { text: "x", lang: "en" },
        media: undefined,
        metrics: { likes: 0, reposts: 0, replies: 0 },
        timestamps: { created: "2026-01-01T00:00:00.000Z", scraped: "2026-01-01T00:05:00.000Z" },
        raw_url: `https://example.com/${id}`,
    };
}

function sampleResult(postId: string): FilterResult {
    return {
        post_id: postId,
        cycle_id: "c1",
        l1_passed: 1,
        l1_reason: null,
        l2_category: null,
        l2_sentiment: null,
        l2_confidence: null,
        l3_relevance: null,
        l3_summary: null,
        l3_reason: null,
        final_status: "pending_l2",
        failure_count: 0,
    };
}

describe("Shell 15 — mobile_devices CRUD", () => {
    let db: DatabaseManager;
    let dir: string;

    beforeEach(() => {
        const r = makeDb();
        db = r.db;
        dir = r.dir;
    });
    afterEach(() => {
        try { db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
    });

    it("createMobileDevice + get round-trip", () => {
        db.createMobileDevice({
            id: "d1", device_name: "iPhone", token_hash: "hash1",
            token_prefix: "abcd1234", scopes: ["mobile:read"], expires_at: null,
        });
        const row = db.getMobileDevice("d1");
        expect(row?.device_name).toBe("iPhone");
        expect(JSON.parse(row!.scopes_json)).toEqual(["mobile:read"]);
    });

    it("findActiveMobileDeviceByPrefix filters revoked rows", () => {
        db.createMobileDevice({
            id: "d1", device_name: "A", token_hash: "h", token_prefix: "pfxA0001",
            scopes: ["mobile:read"], expires_at: null,
        });
        expect(db.findActiveMobileDeviceByPrefix("pfxA0001")?.id).toBe("d1");
        db.revokeMobileDevice("d1");
        expect(db.findActiveMobileDeviceByPrefix("pfxA0001")).toBeNull();
    });

    it("findActiveMobileDeviceByPrefix filters EXPIRED rows", () => {
        const past = "2020-01-01T00:00:00.000Z";
        db.createMobileDevice({
            id: "d2", device_name: "B", token_hash: "h", token_prefix: "pfxB0002",
            scopes: ["mobile:read"], expires_at: past,
        });
        expect(db.findActiveMobileDeviceByPrefix("pfxB0002")).toBeNull();
    });

    it("UNIQUE partial index blocks two live rows with same device_name", () => {
        db.createMobileDevice({
            id: "d1", device_name: "iPhone", token_hash: "h", token_prefix: "px1",
            scopes: ["mobile:read"], expires_at: null,
        });
        expect(() =>
            db.createMobileDevice({
                id: "d2", device_name: "iPhone", token_hash: "h2", token_prefix: "px2",
                scopes: ["mobile:read"], expires_at: null,
            }),
        ).toThrow(/UNIQUE/i);
    });

    it("revoked names are free to reuse", () => {
        db.createMobileDevice({
            id: "d1", device_name: "iPhone", token_hash: "h", token_prefix: "px1",
            scopes: ["mobile:read"], expires_at: null,
        });
        db.revokeMobileDevice("d1");
        // Now insert again with same name — partial index only covers non-revoked
        db.createMobileDevice({
            id: "d2", device_name: "iPhone", token_hash: "h2", token_prefix: "px2",
            scopes: ["mobile:read"], expires_at: null,
        });
        expect(db.findActiveMobileDeviceByName("iPhone")?.id).toBe("d2");
    });

    it("revokeMobileDevice returns false when already revoked", () => {
        db.createMobileDevice({
            id: "d1", device_name: "iPhone", token_hash: "h", token_prefix: "px1",
            scopes: ["mobile:read"], expires_at: null,
        });
        expect(db.revokeMobileDevice("d1")).toBe(true);
        expect(db.revokeMobileDevice("d1")).toBe(false);
    });

    it("rotateMobileDevice: old row renamed + capped, new row inserted atomically", () => {
        db.createMobileDevice({
            id: "d-old", device_name: "iPhone", token_hash: "h-old",
            token_prefix: "oldprefx", scopes: ["mobile:read"], expires_at: "2030-01-01T00:00:00.000Z",
        });
        const cappedExpires = "2026-04-25T00:00:00.000Z";
        db.rotateMobileDevice({
            old_id: "d-old",
            old_rename_to: "iPhone (rotating)",
            old_capped_expires_at: cappedExpires,
            new_row: {
                id: "d-new", device_name: "iPhone",
                token_hash: "h-new", token_prefix: "newprefx",
                scopes: ["mobile:read"], expires_at: "2026-07-17T00:00:00.000Z",
            },
        });
        const oldRow = db.getMobileDevice("d-old");
        const newRow = db.getMobileDevice("d-new");
        expect(oldRow?.device_name).toBe("iPhone (rotating)");
        expect(oldRow?.expires_at).toBe(cappedExpires);
        expect(oldRow?.rotation_pending).toBe(0);
        expect(newRow?.device_name).toBe("iPhone");
        expect(newRow?.token_prefix).toBe("newprefx");
        // Active-name uniqueness invariant preserved after rotation
        expect(db.findActiveMobileDeviceByName("iPhone")?.id).toBe("d-new");
    });
});

describe("Shell 15 — feed_version + shown_at_version", () => {
    let db: DatabaseManager;
    let dir: string;

    beforeEach(() => {
        const r = makeDb();
        db = r.db;
        dir = r.dir;
    });
    afterEach(() => {
        try { db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
    });

    function seed(id: string) {
        db.insertPost(samplePost(id));
        db.insertFilterResult(sampleResult(id));
    }

    it("initial feed_version is 0", () => {
        expect(db.getFeedVersion()).toBe(0);
    });

    it("markPostShownWithVersion bumps counter and pins shown_at_version", () => {
        seed("p1");
        const v = db.markPostShownWithVersion("p1");
        expect(v).toBe(1);
        expect(db.getFeedVersion()).toBe(1);
        const rows = db.getShownPostsSince(0, 10);
        expect(rows).toHaveLength(1);
    });

    it("sequential shown transitions are strictly monotonic and gap-free", () => {
        for (const id of ["p1", "p2", "p3"]) seed(id);
        const v1 = db.markPostShownWithVersion("p1");
        const v2 = db.markPostShownWithVersion("p2");
        const v3 = db.markPostShownWithVersion("p3");
        expect([v1, v2, v3]).toEqual([1, 2, 3]);
        expect(db.getFeedVersion()).toBe(3);
    });

    it("getShownPostsSince returns only posts with shown_at_version > sinceVersion", () => {
        for (const id of ["p1", "p2", "p3"]) seed(id);
        db.markPostShownWithVersion("p1");
        db.markPostShownWithVersion("p2");
        db.markPostShownWithVersion("p3");

        const all = db.getShownPostsSince(0, 10);
        expect(all.map((r) => r.id)).toEqual(["p1", "p2", "p3"]);

        const afterOne = db.getShownPostsSince(1, 10);
        expect(afterOne.map((r) => r.id)).toEqual(["p2", "p3"]);

        const afterTwo = db.getShownPostsSince(2, 10);
        expect(afterTwo.map((r) => r.id)).toEqual(["p3"]);

        const afterAll = db.getShownPostsSince(3, 10);
        expect(afterAll).toHaveLength(0);
    });

    it("LIMIT truncates results (pagination envelope relies on fetching LIMIT+1)", () => {
        for (let i = 1; i <= 5; i++) seed(`p${i}`);
        for (let i = 1; i <= 5; i++) db.markPostShownWithVersion(`p${i}`);
        const page = db.getShownPostsSince(0, 2);
        expect(page).toHaveLength(2);
        expect(page.map((r) => r.id)).toEqual(["p1", "p2"]);
    });

    it("non-shown posts never increment the counter", () => {
        seed("p1");
        // Manually flip to filtered_l3 WITHOUT calling markPostShownWithVersion
        db.updateFilterResult("p1", { final_status: "filtered_l3" });
        expect(db.getFeedVersion()).toBe(0);
        expect(db.getShownPostsSince(0, 10)).toHaveLength(0);
    });
});
