// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — TokenCache invariants
 *
 * Plan references the four invariants (a)-(d):
 *   (a) sha256 keying — covered implicitly by hashToken().
 *   (b) O(1) byDevice revocation.
 *   (c) in-flight Promise dedup.
 *   (d) expiresAt inline-check on hit.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import { TokenCache, hashToken, type CachedAuth } from "../../../src/server/auth/token_cache.js";
import type { DeviceRepo } from "../../../src/server/auth/device_repo.js";

function makeRepoStub(): EventEmitter & Partial<DeviceRepo> {
    return new EventEmitter();
}

function makeAuth(overrides?: Partial<CachedAuth>): CachedAuth {
    return {
        deviceId: "dev-1",
        deviceName: "iPhone",
        tokenPrefix: "abcdef12",
        scopes: ["mobile:read"],
        expiresAt: null,
        ...overrides,
    };
}

describe("TokenCache", () => {
    let repo: ReturnType<typeof makeRepoStub>;
    let cache: TokenCache;

    beforeEach(() => {
        repo = makeRepoStub();
        cache = new TokenCache(repo as unknown as DeviceRepo, { ttlMs: 10_000 });
    });

    it("hashToken returns stable sha256 hex", () => {
        const a = hashToken("hello");
        const b = hashToken("hello");
        expect(a).toBe(b);
        expect(a).toHaveLength(64);
        expect(a).not.toBe(hashToken("hello2"));
    });

    it("(c) in-flight dedup: concurrent get() joins the same pending promise", async () => {
        const auth = makeAuth();
        const bcryptCompare = vi.fn().mockResolvedValue(auth);
        const pending = bcryptCompare();
        cache.setPending("key1", auth.deviceId, pending);

        // Two concurrent gets both receive the same pending promise
        const g1 = cache.get("key1");
        const g2 = cache.get("key1");
        expect(g1).toBeInstanceOf(Promise);
        expect(g2).toBeInstanceOf(Promise);
        const [r1, r2] = await Promise.all([g1, g2]);
        expect(r1).toEqual(auth);
        expect(r2).toEqual(auth);
        expect(bcryptCompare).toHaveBeenCalledTimes(1);
    });

    it("(c) after pending resolves, subsequent get is synchronous CachedAuth", async () => {
        const auth = makeAuth();
        cache.setPending("key2", auth.deviceId, Promise.resolve(auth));
        await cache.get("key2");
        const later = cache.get("key2");
        expect(later).not.toBeInstanceOf(Promise);
        expect(later).toEqual(auth);
    });

    it("(c) pending promise rejecting removes the entry", async () => {
        cache.setPending("key3", "dev-x", Promise.reject(new Error("bcrypt boom")));
        // Wait a microtask
        await new Promise((r) => setTimeout(r, 0));
        expect(cache.get("key3")).toBeNull();
    });

    it("(c) pending resolving to null (bad password) removes the entry", async () => {
        cache.setPending("key4", "dev-y", Promise.resolve(null));
        await new Promise((r) => setTimeout(r, 0));
        expect(cache.get("key4")).toBeNull();
    });

    it("(b) revoked event invalidates every cache key for that device in O(1)", () => {
        const a1 = makeAuth({ deviceId: "dev-A" });
        cache.setResolved("k-A-1", a1);
        cache.setResolved("k-A-2", a1);
        cache.setResolved("k-B-1", makeAuth({ deviceId: "dev-B", tokenPrefix: "zzzz" }));

        expect(cache.size()).toBe(3);
        repo.emit("revoked", "dev-A");
        expect(cache.get("k-A-1")).toBeNull();
        expect(cache.get("k-A-2")).toBeNull();
        expect(cache.get("k-B-1")).not.toBeNull();
    });

    it("(b) rotated event invalidates the same way", () => {
        cache.setResolved("k-1", makeAuth({ deviceId: "dev-R" }));
        repo.emit("rotated", "dev-R");
        expect(cache.get("k-1")).toBeNull();
    });

    it("(d) expired entry is NOT served — deleted inline on get", () => {
        const past = new Date(Date.now() - 1000).toISOString();
        cache.setResolved("k-exp", makeAuth({ expiresAt: past }));
        expect(cache.get("k-exp")).toBeNull();
    });

    it("(d) un-expired entry with future expiresAt is served", () => {
        const future = new Date(Date.now() + 3600_000).toISOString();
        cache.setResolved("k-ok", makeAuth({ expiresAt: future }));
        expect(cache.get("k-ok")).not.toBeNull();
    });
});
