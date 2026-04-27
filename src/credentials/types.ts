// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — Credential System Types
 *
 * Shared types, Zod schemas, scope matrix, and custom errors
 * for the credential lifecycle system.
 *
 * @module credentials/types
 */

import { z } from "zod";

// ============================================================
// TYPE ALIASES
// ============================================================

/** Credential type enum */
export type CredentialType =
    | "twitter_session"
    | "llm_anthropic"
    | "llm_openai"
    | "proxy";

/** Credential status */
export type CredentialStatus = "active" | "expired" | "not_configured";

/** Component that can receive credentials via IPC */
export type CredentialConsumer = "scraper" | "core";

// ============================================================
// INTERFACES
// ============================================================

/**
 * Credential metadata (NEVER includes value).
 * Used in API responses and Dashboard — safe to expose.
 */
export interface CredentialSummary {
    id: string;
    type: CredentialType;
    status: CredentialStatus;
    provider?: string; // e.g. 'anthropic', 'openai'
    associated_handle?: string; // e.g. '@myhandle'
    last_used?: string; // ISO 8601
    created_at: string; // ISO 8601
}

/**
 * Internal credential record (includes plaintext value).
 * ONLY exists in memory. NEVER serialized to logs or HTTP responses.
 */
export interface CredentialRecord {
    id: string;
    type: CredentialType;
    /**
     * Credential value as string. ONLY in memory, NEVER logged.
     *
     * Serialization contract:
     * - Simple values (LLM API keys): stored as-is (plain string).
     * - Complex values (Twitter session cookies = {auth_token, ct0, ...}):
     *   serialized via JSON.stringify() before storage.
     *   getForIPC() returns the raw JSON string — scraper calls JSON.parse().
     */
    value: string;
    status: CredentialStatus;
    provider?: string;
    associated_handle?: string;
    last_used?: string;
    created_at: string;
}

// ============================================================
// ZOD SCHEMAS
// ============================================================

/** Single credential entry schema (used inside store map) */
export const CredentialEntrySchema = z.object({
    type: z.enum(["twitter_session", "llm_anthropic", "llm_openai", "proxy"]),
    /**
     * Always a string. Complex values (e.g. Twitter cookies)
     * are JSON.stringify()'d before storage.
     */
    value: z.string().min(1),
    status: z.enum(["active", "expired", "not_configured"]),
    provider: z.string().optional(),
    associated_handle: z.string().optional(),
    last_used: z.string().datetime().optional(),
    created_at: z.string().datetime(),
});

/**
 * Encrypted store format on disk.
 * Uses z.record (map) keyed by credential ID for O(1) lookup.
 * get(id) = store.credentials[id], list() = Object.values(store.credentials)
 */
export const CredentialStoreSchema = z.object({
    version: z.literal(1),
    credentials: z.record(z.string(), CredentialEntrySchema),
});

export type CredentialStore = z.infer<typeof CredentialStoreSchema>;

// ============================================================
// SCOPE MATRIX
// ============================================================

/**
 * Which consumer can access which credential type.
 * Hardcoded — not configurable. Guardian NEVER appears here.
 */
export const SCOPE_MATRIX: Record<CredentialType, CredentialConsumer[]> = {
    twitter_session: ["core", "scraper"], // Core for delivery, Scraper via IPC
    llm_anthropic: ["core"], // Core only — API calls
    llm_openai: ["core"], // Core only — API calls
    proxy: ["core", "scraper"], // Both — network routing
};

// ============================================================
// CUSTOM ERRORS
// ============================================================

/** Thrown when a consumer attempts to access a credential outside its scope */
export class CredentialScopeError extends Error {
    constructor(type: CredentialType, consumer: CredentialConsumer) {
        super(
            `Credential type '${type}' is not accessible by '${consumer}'`,
        );
        this.name = "CredentialScopeError";
    }
}

/** Thrown when decryption fails (wrong key or tampered data) */
export class DecryptionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DecryptionError";
    }
}

/** Thrown when credentials.enc is corrupt or unparseable */
export class CredentialStoreCorruptError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CredentialStoreCorruptError";
    }
}
