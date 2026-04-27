// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 2 — Audit Logger (Backward Compatibility Wrapper)
 *
 * Original class-based API preserved for existing callsites.
 * Internally delegates sanitization to `src/core/audit.ts`.
 *
 * For NEW code, prefer `createAuditLogger(db)` from `src/core/audit.ts`.
 *
 * TB-4: This is the ONLY database interface Guardian receives.
 * Guardian NEVER gets a DatabaseManager reference.
 *
 * @module storage/audit_logger
 */

import type { DatabaseManager } from "./database.js";
import {
    sanitizeMetadata,
    createAuditLogger,
    type AuditFunction,
    type AuditActor,
    type AuditAction,
} from "../core/audit.js";

// Re-export new API for forward migration
export { createAuditLogger, sanitizeMetadata } from "../core/audit.js";
export type { AuditFunction, AuditEntry } from "../core/audit.js";

// Re-export types for backward compatibility (same names as Shell 2/3)
export type { AuditAction, AuditActor };

// ============================================================
// AUDIT LOGGER CLASS (backward compatible)
// ============================================================

/**
 * Never-throws audit logger (class-based API).
 *
 * DB failure → stderr + continue. Pipeline MUST NOT crash due to audit logging.
 * Loss of an audit entry is preferable to a system crash.
 *
 * @deprecated Prefer `createAuditLogger(db)` from `src/core/audit.ts` for new code.
 */
export class AuditLogger {
    private readonly auditFn: AuditFunction;

    constructor(private readonly db: DatabaseManager) {
        this.auditFn = createAuditLogger(db);
    }

    /**
     * Log an audit event. Never throws.
     *
     * @param actor - Who performed the action
     * @param action - What action was performed
     * @param target - Optional target of the action (e.g., config path, post ID)
     * @param metadata - Optional metadata object (sensitive keys will be redacted)
     */
    log(
        actor: AuditActor,
        action: AuditAction,
        target?: string,
        metadata?: Record<string, unknown>,
    ): void {
        this.auditFn({
            actor,
            action,
            target,
            metadata,
        });
    }
}

// Export sanitizeMetadata under the old test name for backward compatibility
export { sanitizeMetadata as _sanitizeMetadataForTesting };
