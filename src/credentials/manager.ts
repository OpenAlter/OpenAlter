// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 1 — Credential Manager
 *
 * CRUD for credentials with encrypted disk store, atomic writes,
 * scope enforcement, and Zod validation.
 *
 * Store format: AES-256-GCM encrypted JSON file (credentials.enc).
 * Store schema: z.record(id, entry) — map keyed by credential ID for O(1) lookup.
 *
 * SI-20: Audit events NEVER contain credential values.
 * SI-22: list() returns CredentialSummary[] — no value property.
 * SI-25: Atomic write: tmp → fsync → rename.
 *
 * Store location (PoC): config/credentials.enc
 * TODO Production: ~/.shell/credentials.enc
 *
 * @module credentials/manager
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { encrypt, decrypt } from "./crypto.js";
import type { MasterKeyProvider } from "./master_key_provider.js";
import {
    CredentialStoreSchema,
    SCOPE_MATRIX,
    CredentialScopeError,
    CredentialStoreCorruptError,
    DecryptionError,
    type CredentialStore,
    type CredentialType,
    type CredentialStatus,
    type CredentialConsumer,
    type CredentialSummary,
    type CredentialRecord,
} from "./types.js";
import type { AuditFunction } from "../core/audit.js";

// ============================================================
// OPTIONS
// ============================================================

export interface CredentialManagerOptions {
    /** Path to credentials.enc file.
     *  PoC default: config/credentials.enc (project dir)
     *  TODO Production: ~/.shell/credentials.enc */
    storePath: string;
    masterKeyProvider: MasterKeyProvider;
    /** Optional audit logger (AuditFunction from core/audit.ts) */
    audit?: AuditFunction;
}

// ============================================================
// CREDENTIAL MANAGER
// ============================================================

export class CredentialManager {
    private readonly storePath: string;
    private readonly tmpPath: string;
    private readonly masterKeyProvider: MasterKeyProvider;
    private readonly audit: AuditFunction | null;
    private store: CredentialStore;

    constructor(options: CredentialManagerOptions) {
        this.storePath = options.storePath;
        this.tmpPath = `${options.storePath}.tmp`;
        this.masterKeyProvider = options.masterKeyProvider;
        this.audit = options.audit ?? null;
        this.store = { version: 1, credentials: {} };
    }

    // ---------------------------------------------------------------
    // initialize()
    // ---------------------------------------------------------------

    /**
     * Initialize: read credentials.enc from disk, decrypt, validate.
     * If file doesn't exist → create empty store.
     * If corrupt → throw CredentialStoreCorruptError with repair instructions.
     * If leftover .tmp exists → log warning.
     */
    async initialize(): Promise<void> {
        // Check for leftover tmp file from crash
        if (fs.existsSync(this.tmpPath)) {
            process.stderr.write(
                "Warning: Found leftover tmp file — run `shell auth repair` if store is corrupted.\n",
            );
        }

        // Ensure parent directory exists
        const dir = path.dirname(this.storePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        if (!fs.existsSync(this.storePath)) {
            // First run: create empty store
            this.store = { version: 1, credentials: {} };
            this.writeToDisk();
            return;
        }

        // Read and decrypt existing store
        const raw = fs.readFileSync(this.storePath);
        const key = this.masterKeyProvider.getKey();

        let plaintext: string;
        try {
            plaintext = decrypt(raw, key);
        } catch (err) {
            if (err instanceof DecryptionError) {
                throw err; // Wrong master key — propagate as-is
            }
            throw new DecryptionError(
                `Failed to decrypt credential store: ${(err as Error).message}`,
            );
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(plaintext);
        } catch {
            throw new CredentialStoreCorruptError(
                "Credential store is corrupt (invalid JSON). Run `shell auth repair` to attempt recovery.",
            );
        }

        const result = CredentialStoreSchema.safeParse(parsed);
        if (!result.success) {
            throw new CredentialStoreCorruptError(
                "Credential store is corrupt. Run `shell auth repair` to attempt recovery.",
            );
        }

        this.store = result.data;
    }

    // ---------------------------------------------------------------
    // get()
    // ---------------------------------------------------------------

    /**
     * Get credential by ID. Returns null if not found.
     * INTERNAL USE ONLY — returns full record including value.
     */
    get(id: string): CredentialRecord | null {
        const entry = this.store.credentials[id];
        if (!entry) {
            return null;
        }
        return { id, ...entry };
    }

    // ---------------------------------------------------------------
    // getForIPC()
    // ---------------------------------------------------------------

    /**
     * Get credential value for IPC delivery to a specific consumer.
     * Enforces scope matrix. Throws CredentialScopeError if denied.
     * Returns the raw value string (not the full record).
     *
     * For complex values (Twitter session), this is a JSON string —
     * consumer calls JSON.parse().
     *
     * SI-21: Scraper receives credentials via stdin IPC pipe only.
     */
    getForIPC(id: string, consumer: CredentialConsumer): string {
        const entry = this.store.credentials[id];
        if (!entry) {
            throw new Error(`Credential '${id}' not found`);
        }

        const allowed = SCOPE_MATRIX[entry.type];
        if (!allowed.includes(consumer)) {
            throw new CredentialScopeError(entry.type, consumer);
        }

        return entry.value;
    }

    // ---------------------------------------------------------------
    // set()
    // ---------------------------------------------------------------

    /**
     * Set or update a credential.
     * Atomic write: encrypt → tmp → fsync → rename.
     * Audits: credential.created (without value — SI-20).
     *
     * Value serialization contract:
     * - Simple values (LLM API keys): pass as-is.
     * - Complex values (Twitter cookies): caller must JSON.stringify() before calling set().
     */
    async set(
        id: string,
        type: CredentialType,
        value: string,
        metadata?: { provider?: string; associated_handle?: string },
    ): Promise<void> {
        this.store.credentials[id] = {
            type,
            value,
            status: "active",
            provider: metadata?.provider,
            associated_handle: metadata?.associated_handle,
            created_at: new Date().toISOString(),
        };

        this.writeToDisk();

        // Audit: credential.created — NEVER include value (SI-20)
        this.audit?.({
            actor: "operator",
            action: "credential.created",
            target: id,
            metadata: { id, type, provider: metadata?.provider },
        });
    }

    // ---------------------------------------------------------------
    // markExpired()
    // ---------------------------------------------------------------

    /**
     * Mark credential as expired.
     * Called when scraper reports credential_expired IPC message.
     */
    async markExpired(id: string): Promise<void> {
        const entry = this.store.credentials[id];
        if (!entry) {
            return; // Silently ignore — credential not found
        }

        entry.status = "expired";
        this.writeToDisk();

        this.audit?.({
            actor: "system",
            action: "credential.expired",
            target: id,
            metadata: { id, type: entry.type },
        });
    }

    // ---------------------------------------------------------------
    // delete()
    // ---------------------------------------------------------------

    /**
     * Delete (revoke) a credential.
     * Audits: credential.revoked.
     */
    async delete(id: string): Promise<void> {
        const entry = this.store.credentials[id];
        if (!entry) {
            return; // Silently ignore — credential not found
        }

        const type = entry.type;
        delete this.store.credentials[id];
        this.writeToDisk();

        this.audit?.({
            actor: "operator",
            action: "credential.revoked",
            target: id,
            metadata: { id, type },
        });
    }

    // ---------------------------------------------------------------
    // list() — SI-22
    // ---------------------------------------------------------------

    /**
     * List all credentials WITHOUT values (SI-22).
     * Returns CredentialSummary[] — never exposes value field.
     * The CredentialSummary type structurally lacks a `value` property.
     */
    list(): CredentialSummary[] {
        return Object.entries(this.store.credentials).map(
            ([id, entry]): CredentialSummary => ({
                id,
                type: entry.type,
                status: entry.status,
                provider: entry.provider,
                associated_handle: entry.associated_handle,
                last_used: entry.last_used,
                created_at: entry.created_at,
            }),
        );
    }

    // ---------------------------------------------------------------
    // getStatus()
    // ---------------------------------------------------------------

    /**
     * Get status of a specific credential.
     * Returns 'not_configured' for nonexistent credentials.
     */
    getStatus(id: string): CredentialStatus {
        const entry = this.store.credentials[id];
        if (!entry) {
            return "not_configured";
        }
        return entry.status;
    }

    // ---------------------------------------------------------------
    // repair()
    // ---------------------------------------------------------------

    /**
     * Attempt to repair a corrupt store.
     * - If credentials.enc.tmp exists → try to use it
     * - If both corrupt → create empty store
     */
    async repair(): Promise<{ recovered: boolean; message: string }> {
        const tmpExists = fs.existsSync(this.tmpPath);
        const mainExists = fs.existsSync(this.storePath);

        // Case 1: tmp exists — check if main is OK first
        if (tmpExists && mainExists) {
            try {
                // Try reading main store
                const raw = fs.readFileSync(this.storePath);
                const key = this.masterKeyProvider.getKey();
                const plaintext = decrypt(raw, key);
                const parsed = JSON.parse(plaintext);
                CredentialStoreSchema.parse(parsed);

                // Main is valid — delete tmp
                fs.unlinkSync(this.tmpPath);
                return {
                    recovered: false,
                    message:
                        "Store OK, removed leftover tmp file",
                };
            } catch {
                // Main is corrupt — try recovering from tmp
                try {
                    fs.renameSync(this.tmpPath, this.storePath);
                    fs.chmodSync(this.storePath, 0o600);
                    await this.initialize();
                    return {
                        recovered: true,
                        message: "Recovered from tmp file",
                    };
                } catch {
                    // Both corrupt — create empty store
                    this.store = { version: 1, credentials: {} };
                    this.writeToDisk();
                    return {
                        recovered: false,
                        message:
                            "Store was corrupt and unrecoverable. Created empty store.",
                    };
                }
            }
        }

        // Case 2: tmp exists, no main
        if (tmpExists && !mainExists) {
            try {
                fs.renameSync(this.tmpPath, this.storePath);
                fs.chmodSync(this.storePath, 0o600);
                await this.initialize();
                return {
                    recovered: true,
                    message: "Recovered from tmp file",
                };
            } catch {
                this.store = { version: 1, credentials: {} };
                this.writeToDisk();
                return {
                    recovered: false,
                    message:
                        "Store was corrupt and unrecoverable. Created empty store.",
                };
            }
        }

        // Case 3: no tmp, main corrupt
        if (!tmpExists && mainExists) {
            try {
                const raw = fs.readFileSync(this.storePath);
                const key = this.masterKeyProvider.getKey();
                const plaintext = decrypt(raw, key);
                const parsed = JSON.parse(plaintext);
                CredentialStoreSchema.parse(parsed);
                this.store = parsed as CredentialStore;
                return {
                    recovered: false,
                    message: "Store is valid, no repair needed.",
                };
            } catch {
                this.store = { version: 1, credentials: {} };
                this.writeToDisk();
                return {
                    recovered: false,
                    message:
                        "Store was corrupt and unrecoverable. Created empty store.",
                };
            }
        }

        // Case 4: nothing exists — create empty
        this.store = { version: 1, credentials: {} };
        this.writeToDisk();
        return {
            recovered: false,
            message: "No store found. Created empty store.",
        };
    }

    // ---------------------------------------------------------------
    // Private: writeToDisk() — SI-25 atomic write
    // ---------------------------------------------------------------

    /**
     * Encrypt and write store to disk atomically.
     * Pattern: encrypt → write tmp → fsync → rename → chmod 600
     *
     * SI-25: This is the ONLY write path. No direct writeFileSync to credentials.enc.
     */
    private writeToDisk(): void {
        const key = this.masterKeyProvider.getKey();
        const plaintext = JSON.stringify(this.store);
        const encrypted = encrypt(plaintext, key);

        // Write to tmp file with fsync
        const fd = fs.openSync(this.tmpPath, "w", 0o600);
        try {
            fs.writeSync(fd, encrypted);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }

        // Atomic rename tmp → main
        fs.renameSync(this.tmpPath, this.storePath);

        // Set permissions after rename (rename doesn't always preserve mode)
        fs.chmodSync(this.storePath, 0o600);
    }
}
