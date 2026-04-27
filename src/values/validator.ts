// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 1 — Values Validator
 * @module values/validator
 *
 * Security-critical validation for operator values before LLM injection.
 * Values are injected into system prompts — prompt injection via config
 * is a real attack vector. This validator enforces strict rules.
 */

import type { RawValuesConfig, ValidatedValues, ValuesCategory } from '../types/values.js';

// ============================================================================
// Constants
// ============================================================================

/** Forbidden patterns that indicate prompt injection attempts */
export const FORBIDDEN_PATTERNS: readonly RegExp[] = [
    /\bignore\b/i,
    /\boverride\b/i,
    /\bforget\b/i,
    /\bdisregard\b/i,
    /system\s*prompt/i,
    /you\s+are\b/i,
    /act\s+as\b/i,
    /\brole\s*play/i,
];

/** Characters forbidden in values (XML-unsafe) — stripped, not rejected */
export const FORBIDDEN_CHARS = /[<>{}]/g;

/** Maximum length for a single value string */
export const MAX_VALUE_LENGTH = 200;

/** Maximum length for identity.self_description (Shell 17). */
export const MAX_SELF_DESCRIPTION_LENGTH = 500;

/** Maximum number of values per category */
export const MAX_VALUES_PER_CATEGORY = 10;

// ============================================================================
// Single Value Validation
// ============================================================================

/**
 * Validate and sanitize a single value string.
 *
 * @param value - The raw value string to validate
 * @param _category - The category (for logging context, unused in validation logic)
 * @returns Sanitized string, or null if rejected
 */
export function validateValue(value: unknown, _category: string): string | null {
    // Non-string or empty → reject
    if (typeof value !== 'string' || value.trim().length === 0) {
        return null;
    }

    const trimmed = value.trim();

    // Length check (beyond what Zod catches — defense in depth)
    if (trimmed.length > MAX_VALUE_LENGTH) {
        return null;
    }

    // Forbidden pattern check (prompt injection defense)
    for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(trimmed)) {
            return null;
        }
    }

    // Strip forbidden chars (less disruptive than full rejection)
    const sanitized = trimmed.replace(FORBIDDEN_CHARS, '');

    // If stripping made it empty, reject
    if (sanitized.trim().length === 0) {
        return null;
    }

    return sanitized;
}

// ============================================================================
// Bulk Validation
// ============================================================================

/** Default empty values config */
const EMPTY_VALUES: ValidatedValues = {
    epistemic: [],
    deliberative: [],
    ethical_boundaries: [],
    communication: [],
};

/**
 * Validate all values across all categories.
 * Applies per-value validation and enforces MAX_VALUES_PER_CATEGORY cap.
 *
 * @param raw - Raw values config from operator.yaml (may be undefined/null)
 * @returns ValidatedValues with only valid entries
 */
export function validateAllValues(raw: RawValuesConfig | undefined | null): ValidatedValues {
    if (!raw) {
        return { ...EMPTY_VALUES };
    }

    const categories: ValuesCategory[] = ['epistemic', 'deliberative', 'ethical_boundaries', 'communication'];
    const result: ValidatedValues = { ...EMPTY_VALUES };

    for (const category of categories) {
        const rawValues = raw[category];
        if (!Array.isArray(rawValues)) {
            result[category] = [];
            continue;
        }

        const validated: string[] = [];
        for (const value of rawValues) {
            if (validated.length >= MAX_VALUES_PER_CATEGORY) {
                break;
            }
            const sanitized = validateValue(value, category);
            if (sanitized !== null) {
                validated.push(sanitized);
            }
        }

        result[category] = validated;
    }

    return result;
}

// ============================================================================
// Self-description validation (Shell 17)
// ============================================================================

/**
 * Validate and sanitize identity.self_description before it reaches the
 * L3 system prompt.
 *
 * Applies the same prompt-injection defense as individual values
 * (FORBIDDEN_PATTERNS → reject entirely) plus XML-unsafe char stripping.
 * Rejection is silent — the caller gets an empty string and ValuesEngine
 * omits the <self_description> tag from the compiled fragment.
 *
 * Returns the sanitized string (possibly empty). Never null.
 */
export function validateSelfDescription(value: unknown): string {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (trimmed.length === 0) return "";
    if (trimmed.length > MAX_SELF_DESCRIPTION_LENGTH) return "";

    for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(trimmed)) return "";
    }

    const sanitized = trimmed.replace(FORBIDDEN_CHARS, "");
    // Collapse any whitespace runs the strip may have left behind so
    // "<tag> events" doesn't become "tag  events".
    return sanitized.replace(/\s+/g, " ").trim();
}
