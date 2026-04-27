// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: in-process token verification cache.
 *
 * Satisfies four invariants from the plan:
 *  (a) Key derivation: `cacheKey = sha256(token)`. No plaintext in the map.
 *  (b) O(1) revocation via `byDevice` secondary index; listens for
 *      `revoked` / `rotated` events from DeviceRepo.
 *  (c) In-flight dedup: `primary` stores `CachedAuth | Promise<CachedAuth>`;
 *      concurrent callers join the same bcrypt promise.
 *  (d) expiresAt verified on every hit — a token that expired in DB is never
 *      served from cache beyond its own expiry.
 *
 * TTL is configurable (default 60 s). The LRU cap bounds memory; 1000 entries
 * at <200 bytes each is ~200 KB.
 */

import { createHash } from "node:crypto";
import { LRUCache } from "lru-cache";
import type { Scope } from "./scope_middleware.js";
import type { DeviceRepo } from "./device_repo.js";

export interface CachedAuth {
    deviceId: string;
    deviceName: string;
    tokenPrefix: string;
    scopes: Scope[];
    /** ISO 8601 UTC string, or null for never-expire. */
    expiresAt: string | null;
}

type Entry = CachedAuth | Promise<CachedAuth | null>;

export interface TokenCacheOptions {
    /** TTL in milliseconds. Default 60_000. */
    ttlMs?: number;
    /** LRU capacity. Default 1000. */
    max?: number;
    /** Clock for tests. Default Date.now. */
    now?: () => number;
}

export function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export class TokenCache {
    private readonly primary: LRUCache<string, Entry>;
    private readonly byDevice: Map<string, Set<string>> = new Map();
    private readonly now: () => number;

    constructor(deviceRepo: DeviceRepo, opts: TokenCacheOptions = {}) {
        const ttlMs = opts.ttlMs ?? 60_000;
        const max = opts.max ?? 1000;
        this.now = opts.now ?? Date.now;

        this.primary = new LRUCache<string, Entry>({
            max,
            ttl: ttlMs,
            // Release the byDevice back-pointer when lru-cache evicts/expires
            // an entry. Without this, the secondary index drifts and the
            // revocation path silently no-ops.
            dispose: (value, key): void => {
                if (value instanceof Promise) return;
                this.byDevice.get(value.deviceId)?.delete(key);
            },
        });

        deviceRepo.on("revoked", (id) => this.invalidateByDevice(id));
        deviceRepo.on("rotated", (id) => this.invalidateByDevice(id));
    }

    /**
     * Get a cached auth or a joined in-flight promise. Returns null on miss or
     * expired. Callers may await the returned value without checking type.
     */
    get(key: string): Entry | null {
        const existing = this.primary.get(key);
        if (!existing) return null;
        if (existing instanceof Promise) return existing;
        if (this.isExpired(existing)) {
            this.primary.delete(key);
            return null;
        }
        return existing;
    }

    /**
     * Record an in-flight verification. MUST be called before awaiting the
     * bcrypt promise so concurrent arrivals join the same work.
     *
     * The then/catch block resolves the promise in place — after settling,
     * subsequent `get` calls return a plain CachedAuth (<1 ms) instead of
     * awaiting a stale thenable.
     */
    setPending(key: string, deviceId: string, promise: Promise<CachedAuth | null>): void {
        this.primary.set(key, promise);
        let bucket = this.byDevice.get(deviceId);
        if (!bucket) {
            bucket = new Set();
            this.byDevice.set(deviceId, bucket);
        }
        bucket.add(key);

        promise
            .then((result) => {
                if (this.primary.get(key) !== promise) return;
                if (result === null) {
                    this.primary.delete(key);
                    bucket!.delete(key);
                    return;
                }
                this.primary.set(key, result);
            })
            .catch(() => {
                this.primary.delete(key);
                bucket!.delete(key);
            });
    }

    /** Directly store a resolved CachedAuth (used in tests and admin flows). */
    setResolved(key: string, auth: CachedAuth): void {
        this.primary.set(key, auth);
        let bucket = this.byDevice.get(auth.deviceId);
        if (!bucket) {
            bucket = new Set();
            this.byDevice.set(auth.deviceId, bucket);
        }
        bucket.add(key);
    }

    /** Remove every cached entry for a given deviceId. O(1) + O(k) for k keys. */
    invalidateByDevice(deviceId: string): void {
        const bucket = this.byDevice.get(deviceId);
        if (!bucket) return;
        for (const key of bucket) {
            this.primary.delete(key);
        }
        this.byDevice.delete(deviceId);
    }

    /** For tests. */
    size(): number {
        return this.primary.size;
    }

    private isExpired(auth: CachedAuth): boolean {
        if (!auth.expiresAt) return false;
        return Date.parse(auth.expiresAt) <= this.now();
    }
}
