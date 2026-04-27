// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: thin event-emitting wrapper around DatabaseManager mobile-device
 * methods. The token cache subscribes to "revoked" and "rotated" events and
 * invalidates entries for the affected deviceId in the same event-loop tick.
 *
 * Why route everything through this wrapper (even simple reads): the cache
 * must learn about revocations/rotations instantly, but the DB layer should
 * not depend on EventEmitter. Keeping the bridge here means a hypothetical
 * future replacement for the in-memory cache (e.g. Redis) only changes this
 * file.
 */

import { EventEmitter } from "node:events";
import type { DatabaseManager, MobileDeviceRow } from "../../storage/database.js";
import type { Scope } from "./scope_middleware.js";

export interface DeviceRepoEvents {
    revoked: (deviceId: string) => void;
    rotated: (deviceId: string) => void;
}

export class DeviceRepo extends EventEmitter {
    constructor(private readonly db: DatabaseManager) {
        super();
    }

    create(input: {
        id: string;
        deviceName: string;
        tokenHash: string;
        tokenPrefix: string;
        scopes: Scope[];
        expiresAt: string | null;
    }): void {
        this.db.createMobileDevice({
            id: input.id,
            device_name: input.deviceName,
            token_hash: input.tokenHash,
            token_prefix: input.tokenPrefix,
            scopes: input.scopes,
            expires_at: input.expiresAt,
        });
    }

    list(): MobileDeviceRow[] {
        return this.db.listMobileDevices();
    }

    get(id: string): MobileDeviceRow | null {
        return this.db.getMobileDevice(id);
    }

    findActiveByPrefix(prefix: string): MobileDeviceRow | null {
        return this.db.findActiveMobileDeviceByPrefix(prefix);
    }

    findActiveByName(name: string): MobileDeviceRow | null {
        return this.db.findActiveMobileDeviceByName(name);
    }

    touchLastUsed(id: string): void {
        this.db.touchMobileDeviceLastUsed(id);
    }

    /**
     * Revoke a device. Emits "revoked" so the token cache invalidates
     * byDevice[id] in the same tick — a revoked token must NOT be served from
     * cache, and the only guarantee of that is the synchronous emit here.
     */
    revoke(id: string): boolean {
        const changed = this.db.revokeMobileDevice(id);
        if (changed) this.emit("revoked", id);
        return changed;
    }

    markRotationPending(id: string, code: string | null): void {
        this.db.markRotationPending(id, code);
        this.emit("rotated", id);
    }

    clearRotationPending(id: string): void {
        this.db.clearRotationPending(id);
    }

    setExpiresAt(id: string, expiresAt: string | null): void {
        this.db.setMobileDeviceExpiresAt(id, expiresAt);
    }

    /**
     * Atomic rotation. Emits "rotated" once the transaction commits so the
     * cache invalidates the old deviceId. The new row is served fresh on the
     * next request.
     */
    rotate(input: {
        oldId: string;
        oldRenameTo: string;
        oldCappedExpiresAt: string;
        newRow: {
            id: string;
            deviceName: string;
            tokenHash: string;
            tokenPrefix: string;
            scopes: Scope[];
            expiresAt: string | null;
        };
    }): void {
        this.db.rotateMobileDevice({
            old_id: input.oldId,
            old_rename_to: input.oldRenameTo,
            old_capped_expires_at: input.oldCappedExpiresAt,
            new_row: {
                id: input.newRow.id,
                device_name: input.newRow.deviceName,
                token_hash: input.newRow.tokenHash,
                token_prefix: input.newRow.tokenPrefix,
                scopes: input.newRow.scopes,
                expires_at: input.newRow.expiresAt,
            },
        });
        this.emit("rotated", input.oldId);
    }
}
