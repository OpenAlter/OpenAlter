// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 3 — Twitter Session Validator
 *
 * Lightweight validation of Twitter session cookies.
 * Makes a single HTTP request to verify the session is live.
 *
 * Does NOT throw — returns { valid: false } on all error conditions.
 *
 * SI-20: Cookie values are NEVER logged.
 *
 * @module credentials/twitter_validator
 */

import type { CredentialManager } from "./manager.js";

// ============================================================
// TYPES
// ============================================================

export interface TwitterValidationResult {
    valid: boolean;
    /** @handle if session is valid */
    handle?: string;
    /** Why invalid (e.g. 'not_configured', 'expired', 'network_error: ...') */
    reason?: string;
}

// ============================================================
// CONSTANTS
// ============================================================

/**
 * Twitter API endpoint for verifying credentials.
 * TODO: This endpoint may require additional headers (x-csrf-token from ct0).
 * For PoC, a 401/403 response is sufficient signal for expiry.
 */
const VERIFY_URL =
    "https://x.com/i/api/1.1/account/verify_credentials.json";

// ============================================================
// VALIDATE
// ============================================================

/**
 * Lightweight validation of Twitter session cookie.
 *
 * For PoC: validates cookie is present and makes a single
 * lightweight request to verify session is live.
 *
 * Returns:
 * - `{ valid: true, handle }` if session active
 * - `{ valid: false, reason: 'not_configured' }` if no credential stored
 * - `{ valid: false, reason }` if expired or network error
 *
 * Does NOT throw — returns `{ valid: false }` on all error conditions.
 *
 * @param credentialManager - CredentialManager instance
 * @param options - Optional overrides (fetchFn for testing)
 */
export async function validateTwitterSession(
    credentialManager: CredentialManager,
    options?: {
        /** Override fetch for testing */
        fetchFn?: typeof fetch;
    },
): Promise<TwitterValidationResult> {
    // Step 1: Check if credential exists and is active
    const record = credentialManager.get("twitter_session");

    if (!record || record.status !== "active") {
        return { valid: false, reason: "not_configured" };
    }

    // Step 2: Parse cookie value
    let cookies: { auth_token?: string; ct0?: string };
    try {
        cookies = JSON.parse(record.value);
    } catch {
        return { valid: false, reason: "invalid_cookie_format" };
    }

    if (!cookies.auth_token || !cookies.ct0) {
        return {
            valid: false,
            reason: "missing_required_cookie_fields",
        };
    }

    // Step 3: Make verification request
    const fetchFn = options?.fetchFn ?? globalThis.fetch;

    try {
        const response = await fetchFn(VERIFY_URL, {
            method: "GET",
            headers: {
                Cookie: `auth_token=${cookies.auth_token}; ct0=${cookies.ct0}`,
                "x-csrf-token": cookies.ct0,
            },
        });

        // Step 4: Interpret response
        if (response.ok) {
            try {
                const data = (await response.json()) as {
                    screen_name?: string;
                };
                return {
                    valid: true,
                    handle: data.screen_name
                        ? `@${data.screen_name}`
                        : undefined,
                };
            } catch {
                // JSON parse failed but 200 → session is valid
                return { valid: true };
            }
        }

        if (response.status === 401 || response.status === 403) {
            return { valid: false, reason: "expired" };
        }

        return {
            valid: false,
            reason: `unexpected_status: ${response.status}`,
        };
    } catch (err) {
        return {
            valid: false,
            reason: `network_error: ${(err as Error).message}`,
        };
    }
}
