// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 1 — Audit Core
 *
 * Factory-pattern audit logger: `createAuditLogger(db)` returns a closure
 * function `audit(entry)` that performs synchronous, never-throws writes
 * to the audit_log table.
 *
 * Exported `sanitizeMetadata()` recursively redacts sensitive keys from
 * metadata objects before they are serialized to JSON.
 *
 * @module core/audit
 */

import type { DatabaseManager } from "../storage/database.js";

// ============================================================
// TYPES
// ============================================================

/** Audit actor — who performed the action */
export type AuditActor = "operator" | "guardian" | "system" | "scraper";

/** Audit action — what was performed (extensible string union) */
export type AuditAction =
    | "config_update"
    | "config_rollback"
    | "scraper_start"
    | "scraper_done"
    | "scraper_crash"
    | "scraper_timeout"
    | "cycle_start"
    | "cycle_complete"
    | "guardian_patch_denied"
    | "guardian_patch_approved"
    | "guardian_patch_rejected"
    | "credential_expired"
    | "post_dropped"
    | "validation_failure"
    | "anomaly_detected"
    | "model_loaded"
    | "model_unloaded"
    | "l1_filter_complete"
    | "l1_embedding_error"
    | "l2_process_complete"
    | "l3_process_complete"
    | "l2_validation_failure"
    | "l3_validation_failure"
    | "l2_validation_failed"
    | "l3_validation_failed"
    | "l2_transport_error"
    | "l3_transport_error"
    | "l2_poison_pill_dropped"
    | "l3_poison_pill_dropped"
    | "cycle_error"
    // Shell 3: Scheduler events
    | "cycle_started"
    | "cycle_completed"
    | "cycle_empty"
    | "cycle_failed"
    | "scheduler_started"
    | "scheduler_stopped"
    | "scheduler_paused"
    | "scheduler_resumed"
    // Shell 3: Feedback events
    | "feedback_submitted"
    | "post_rescued"
    // Shell 3: API events
    | "api_auth_failure"
    | "api_request"
    // Shell 3: App lifecycle
    | "app_startup"
    | "app_shutdown"
    | "app_ready"
    // Shell 4 Module 3: Instrumentation — config events
    | "config_patch_accepted"
    | "config_patch_rejected"
    | "config_hot_reload"
    // Shell 4 Module 3: Instrumentation — credential events (TODO: components)
    | "credential_decrypted"
    | "credential_stored"
    // Shell 4 Module 3: Instrumentation — Ollama connection events
    | "ollama_connected"
    | "ollama_disconnected"
    // Shell 4 Module 3: Instrumentation — health check
    | "health_check_completed"
    // Shell 6: RAG feedback events
    | "rag_feedback_submitted"
    | "rag_context_enabled"
    | "source_priority_updated"
    | "source_priority_deleted"
    | "list_members_updated"
    // Shell 8: Values Engine events
    | "values_loaded"
    // Shell 12: Credential lifecycle events
    | "credential.created"
    | "credential.expired"
    | "credential.revoked"
    | "credential.reauth_started"
    | "credential.reauth_completed"
    | "credential.ipc_delivered"
    | "masterkey.unlocked"
    | "masterkey.locked"
    // Extension point: string allows future actions without type changes
    | (string & {});

/** Entry passed to the audit function */
export interface AuditEntry {
    actor: AuditActor;
    action: string;
    target?: string;
    metadata?: Record<string, unknown>;
}

/** Function signature returned by createAuditLogger */
export type AuditFunction = (entry: AuditEntry) => void;

// ============================================================
// METADATA SANITIZATION
// ============================================================

/**
 * Explicit denylist of sensitive metadata keys (14 keys).
 * Matched case-insensitively via key.toLowerCase().
 * NOT regex/substring — exact lowercased key match only.
 * "token_count" is NOT redacted (not in denylist).
 * "token" IS redacted.
 */
const REDACTED_KEYS = new Set([
    "password",
    "passwd",
    "token",
    "access_token",
    "refresh_token",
    "cookie",
    "cookies",
    "secret",
    "api_key",
    "api_secret",
    "api_token",
    "session",
    "session_id",
    "authorization",
    "credential",
    "private_key",
]);

const REDACTED = "[REDACTED]";

/**
 * Recursively sanitize a metadata value.
 * Replaces values of denylist keys with "[REDACTED]" at all nesting levels.
 *
 * Features over Shell 2 version:
 * - Case-insensitive key matching (catches Token, TOKEN, token)
 * - Array traversal (sanitizes objects inside arrays)
 * - Depth guard (depth > 10 → returns as-is, prevents stack overflow)
 * - Handles null/undefined/primitives gracefully
 */
export function sanitizeMetadata(obj: unknown, depth = 0): unknown {
    if (depth > 10) return obj;
    if (obj === null || obj === undefined) return obj;
    if (typeof obj !== "object") return obj;
    if (Array.isArray(obj)) {
        return obj.map((item) => sanitizeMetadata(item, depth + 1));
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
        obj as Record<string, unknown>,
    )) {
        if (REDACTED_KEYS.has(key.toLowerCase())) {
            result[key] = REDACTED;
        } else {
            result[key] = sanitizeMetadata(value, depth + 1);
        }
    }
    return result;
}

// ============================================================
// FACTORY: createAuditLogger
// ============================================================

/**
 * Create an audit logging function bound to a DatabaseManager.
 *
 * Returns a closure `audit(entry)` that:
 * - Sanitizes metadata (redacts sensitive keys)
 * - Serializes metadata to JSON
 * - Writes to audit_log via db.insertAuditLog()
 * - NEVER throws (DB failure → stderr, JSON failure → event without metadata)
 *
 * @param db - Initialized DatabaseManager instance
 * @returns AuditFunction — call with { actor, action, target?, metadata? }
 */
export function createAuditLogger(db: DatabaseManager): AuditFunction {
    return function audit(entry: AuditEntry): void {
        let metadataStr: string | null = null;

        if (entry.metadata) {
            try {
                const sanitized = sanitizeMetadata(entry.metadata);
                metadataStr = JSON.stringify(sanitized);
            } catch (err) {
                // JSON.stringify failure (circular reference, BigInt, etc.)
                // Write event WITHOUT metadata, with warning in target
                try {
                    db.insertAuditLog({
                        actor: entry.actor,
                        action: entry.action,
                        target: `${entry.target ?? ""} [metadata serialization failed: ${(err as Error).message}]`.trim(),
                        metadata: undefined,
                    });
                } catch (dbErr) {
                    process.stderr.write(
                        `[AUDIT FALLBACK] Failed to write audit log: ${(dbErr as Error).message}\n`,
                    );
                }
                return;
            }
        }

        try {
            db.insertAuditLog({
                actor: entry.actor,
                action: entry.action,
                target: entry.target,
                metadata: metadataStr ?? undefined,
            });
        } catch (err) {
            // DB write failure — NEVER propagate.
            // stderr as fallback (captured by process logger, won't crash)
            process.stderr.write(
                `[AUDIT FALLBACK] Failed to write audit log: ${(err as Error).message}\n`,
            );
        }
    };
}
