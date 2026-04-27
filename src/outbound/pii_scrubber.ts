// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 0 — PII Scrubber
 * @module outbound/pii_scrubber
 *
 * Heuristic PII detection and scrubbing:
 * - Operator name (fuzzy, diacritics-tolerant)
 * - Email addresses
 * - Phone numbers
 * - URL query parameters (token, session, user_id, sid)
 * - Credit card / account number patterns
 * - Address patterns (flag only, not auto-replace)
 *
 * False positive prevention: short names (<4 chars) only scrubbed
 * when other PII is detected nearby.
 */

import type { PIIAction, ScrubResult, OperatorIdentity } from './types.js';

// ============================================================================
// PII Patterns
// ============================================================================

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const PHONE_REGEX = /(\+?\d{1,3}[-.\s]?)?\(?\d{1,4}\)?[-.\s]?\d{1,4}[-.\s]?\d{1,9}/g;

const CREDIT_CARD_REGEX = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;

/** Sensitive URL query parameter names to strip */
const SENSITIVE_PARAMS = new Set(['token', 'session', 'user_id', 'sid']);

/** URL regex for finding URLs in text */
const URL_REGEX = /https?:\/\/[^\s)>\]]+/g;

/** Simple address heuristic: street number + street name + ZIP/city pattern */
const ADDRESS_REGEX = /\b\d{1,5}\s+[A-Za-z\u00C0-\u024F]+(?:\s+[A-Za-z\u00C0-\u024F]+){0,3}\s*,?\s*\d{4,5}\b/g;

// ============================================================================
// Diacritics Normalization
// ============================================================================

/**
 * Remove diacritics from a string for fuzzy matching.
 * "Čejka" → "Cejka", "naïve" → "naive"
 */
function removeDiacritics(str: string): string {
    return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// ============================================================================
// URL Parameter Stripping
// ============================================================================

/**
 * Strip sensitive query parameters from a URL string.
 * Returns the cleaned URL or null if no changes.
 */
function stripSensitiveParams(url: string): { cleaned: string; stripped: boolean } {
    try {
        const parsed = new URL(url);
        let stripped = false;
        for (const param of [...parsed.searchParams.keys()]) {
            if (SENSITIVE_PARAMS.has(param.toLowerCase())) {
                parsed.searchParams.delete(param);
                stripped = true;
            }
        }
        return { cleaned: stripped ? parsed.toString() : url, stripped };
    } catch {
        // Not a valid URL — return as-is
        return { cleaned: url, stripped: false };
    }
}

// ============================================================================
// Main PII Scrubber
// ============================================================================

/**
 * Scrub PII from text based on operator identity and common patterns.
 *
 * Order of operations:
 * 1. Email detection + replacement
 * 2. Phone detection + replacement
 * 3. Credit card / account number detection + replacement
 * 4. URL parameter stripping
 * 5. Address flagging (flag only, no auto-replace)
 * 6. Operator name detection (context-aware for short names)
 */
export function scrubPII(text: string, operatorIdentity: OperatorIdentity): ScrubResult {
    const actions: PIIAction[] = [];
    let scrubbed = text;

    // 1. Email
    scrubbed = scrubbed.replace(EMAIL_REGEX, (match) => {
        actions.push({
            type: 'email_removed',
            original: '[REDACTED]',
            replacement: '[EMAIL_REDACTED]',
        });
        return '[EMAIL_REDACTED]';
    });

    // 2. Credit card / account numbers (BEFORE phone — phone regex can consume CC digits)
    scrubbed = scrubbed.replace(CREDIT_CARD_REGEX, (match) => {
        actions.push({
            type: 'number_removed',
            original: '[REDACTED]',
            replacement: '[NUMBER_REDACTED]',
        });
        return '[NUMBER_REDACTED]';
    });

    // 3. Phone numbers
    // Filter out short matches that are likely not phone numbers (< 7 digits)
    scrubbed = scrubbed.replace(PHONE_REGEX, (match) => {
        const digits = match.replace(/\D/g, '');
        if (digits.length < 7) return match; // Too short to be a phone number
        actions.push({
            type: 'phone_removed',
            original: '[REDACTED]',
            replacement: '[PHONE_REDACTED]',
        });
        return '[PHONE_REDACTED]';
    });

    // 4. URL parameter stripping
    scrubbed = scrubbed.replace(URL_REGEX, (match) => {
        const { cleaned, stripped } = stripSensitiveParams(match);
        if (stripped) {
            actions.push({
                type: 'url_cleaned',
                original: '[REDACTED]',
                replacement: cleaned,
            });
        }
        return cleaned;
    });

    // 5. Address flagging (flag only — no replacement)
    const addressMatches = scrubbed.match(ADDRESS_REGEX);
    if (addressMatches) {
        for (const _match of addressMatches) {
            actions.push({
                type: 'address_flagged',
                original: '[REDACTED]',
                replacement: '[ADDRESS_FLAGGED]',
            });
        }
        // Note: we do NOT replace addresses — just flag them
    }

    // 6. Operator name detection
    if (operatorIdentity.name && operatorIdentity.name.trim().length > 0) {
        const name = operatorIdentity.name.trim();
        const isShortName = name.length < 4;
        const hasOtherPII = actions.length > 0;

        // Short names only scrubbed if other PII is present (false positive prevention)
        if (!isShortName || hasOtherPII) {
            // Build case-insensitive, diacritics-tolerant pattern
            const normalizedName = removeDiacritics(name);
            const normalizedText = removeDiacritics(scrubbed);

            // Find all occurrences in normalized text, replace in original
            const nameRegex = new RegExp(escapeRegex(normalizedName), 'gi');
            let match: RegExpExecArray | null;
            const replacements: Array<{ start: number; end: number }> = [];

            while ((match = nameRegex.exec(normalizedText)) !== null) {
                replacements.push({ start: match.index, end: match.index + match[0].length });
            }

            // Replace from end to start to preserve indices
            for (let i = replacements.length - 1; i >= 0; i--) {
                const { start, end } = replacements[i];
                scrubbed = scrubbed.slice(0, start) + '[NAME_REDACTED]' + scrubbed.slice(end);
                actions.push({
                    type: 'name_removed',
                    original: '[REDACTED]',
                    replacement: '[NAME_REDACTED]',
                });
            }
        }
    }

    return {
        text: scrubbed,
        actions,
        piiDetected: actions.length > 0,
    };
}

/**
 * Escape special regex characters in a string.
 */
function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
