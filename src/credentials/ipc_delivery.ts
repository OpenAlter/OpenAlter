// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 2 — IPC Credential Delivery
 *
 * Scope-checked credential packaging for scraper container delivery
 * and credential_expired message handling.
 *
 * SI-20: Credential values are NEVER logged. Audit logs {credential_id} only.
 * SI-21: This is the ONLY delivery channel to scraper — via stdin IPC pipe.
 *
 * @module credentials/ipc_delivery
 */

import type { CredentialManager } from "./manager.js";
import { CredentialScopeError } from "./types.js";
import type { AuditFunction } from "../core/audit.js";

// ============================================================
// prepareCredentialsForIPC
// ============================================================

/**
 * Prepare credentials payload for IPC delivery to scraper container.
 *
 * Enforces scope matrix — only delivers credentials where consumer='scraper'
 * is allowed by SCOPE_MATRIX for that credential type.
 *
 * Returns JSON string to be written to container stdin:
 * `{"type":"credentials","twitter_session":"...","proxy":"..."}`
 *
 * Silently skips credentials that are not found or denied by scope.
 *
 * SI-21: This is the ONLY delivery channel to scraper.
 * SI-20: Credential values are NEVER logged. Audit logs {credential_id} only.
 *
 * @param credentialManager - CredentialManager instance
 * @param credentialIds - IDs of credentials to deliver
 * @param audit - Optional audit function
 * @returns JSON string payload for stdin delivery
 */
export function prepareCredentialsForIPC(
    credentialManager: CredentialManager,
    credentialIds: string[],
    audit?: AuditFunction,
): string {
    const payload: Record<string, string> = { type: "credentials" };

    for (const id of credentialIds) {
        try {
            const value = credentialManager.getForIPC(id, "scraper");
            payload[id] = value;

            // Audit delivery — NEVER include value (SI-20)
            audit?.({
                actor: "system",
                action: "credential.ipc_delivered",
                target: id,
                metadata: { credential_id: id },
            });
        } catch (err) {
            if (err instanceof CredentialScopeError) {
                // Silently skip — credential type not allowed for scraper
                continue;
            }
            // Not found or other error — silently skip
            continue;
        }
    }

    return JSON.stringify(payload);
}

// ============================================================
// handleCredentialExpired
// ============================================================

/**
 * Handle credential_expired message received from scraper via IPC.
 * Marks credential as expired in CredentialManager and audits the event.
 *
 * SI-20: Only logs {credential_id, detection_method} — never the credential value.
 *
 * @param credentialManager - CredentialManager instance
 * @param credentialId - ID of the expired credential
 * @param audit - Optional audit function
 */
export async function handleCredentialExpired(
    credentialManager: CredentialManager,
    credentialId: string,
    audit?: AuditFunction,
): Promise<void> {
    await credentialManager.markExpired(credentialId);

    audit?.({
        actor: "system",
        action: "credential.expired",
        target: credentialId,
        metadata: {
            credential_id: credentialId,
            detection_method: "ipc",
        },
    });
}
