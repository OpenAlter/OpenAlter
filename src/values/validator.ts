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

import { z } from "zod";
import { parse as yamlParse } from "yaml";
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

// ============================================================================
// Path B import validation (validateImportedYaml)
// ============================================================================

/**
 * Zod schema for the YAML profile pasted by the operator during Path B
 * onboarding. Field names mirror the prompt template in
 * docs/path-b-prompt.md so model output maps cleanly.
 */
const ImportedYamlSchema = z.object({
    schema_version: z.literal(1),
    interests: z
        .array(
            z.object({
                topic: z.string().min(1).max(200),
                weight: z.number().min(0).max(1),
            }),
        )
        .min(1)
        .max(50),
    avoid: z.array(z.string().min(1).max(200)).max(30).default([]),
    tone: z.enum(["serious", "casual", "technical", "mixed"]).default("mixed"),
    suggested_sources: z
        .array(
            z.object({
                handle: z.string().min(1).max(128),
                platform: z.string().min(1).max(32).default("x"),
            }),
        )
        .max(40)
        .default([]),
    blocked_patterns: z.array(z.string().min(1).max(500)).max(15).default([]),
    red_flags: z.array(z.string().min(1).max(200)).max(10).default([]),
});

export type ImportedYaml = z.infer<typeof ImportedYamlSchema>;

export interface ImportedYamlValidationResult {
    ok: boolean;
    cleaned?: ImportedYaml;
    /** Number of string fields stripped because they matched FORBIDDEN_PATTERNS. */
    scrubbed_count: number;
    /** Number of string fields truncated because they exceeded 200 chars. */
    truncated_count: number;
    /** YAML parse or Zod schema error. Present only when ok === false. */
    parse_error?: string;
}

/** Per-string limit for imported content. Matches the Zod schema's max(200). */
const IMPORTED_STRING_LIMIT = 200;

/**
 * Walks an imported parsed object, applies FORBIDDEN_PATTERNS scrub and
 * 200-char truncation to every string-like field.
 *
 * - Drops array entries whose content matches any FORBIDDEN_PATTERN.
 * - Drops object array entries whose key string fields match.
 * - For top-level scalar strings (e.g. tone), replaces match with "".
 * - Truncates any surviving string > 200 chars (does NOT touch
 *   blocked_patterns which has a 500-char limit per the schema).
 *
 * The cleaned object is then re-validated via Zod; any structural breakage
 * (e.g. interests dropped to 0 entries) surfaces there.
 */
function scrubAndTruncate(input: unknown): {
    cleaned: unknown;
    scrubbed: number;
    truncated: number;
} {
    let scrubbed = 0;
    let truncated = 0;

    function matchesForbidden(s: string): boolean {
        for (const p of FORBIDDEN_PATTERNS) {
            if (p.test(s)) return true;
        }
        return false;
    }

    function clipString(s: string, limit: number): string {
        if (s.length <= limit) return s;
        truncated += 1;
        return s.slice(0, limit);
    }

    function scrubString(s: string, limit: number): string | null {
        if (matchesForbidden(s)) {
            scrubbed += 1;
            return null;
        }
        return clipString(s, limit);
    }

    if (input == null || typeof input !== "object" || Array.isArray(input)) {
        return { cleaned: input, scrubbed, truncated };
    }

    const obj = input as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(obj)) {
        if (typeof value === "string") {
            // Top-level scalar string (e.g. tone): scrub by emptying on
            // match. Zod will reject the empty string downstream if the
            // field is required-non-empty. tone is an enum — empty fails.
            if (matchesForbidden(value)) {
                scrubbed += 1;
                result[key] = "";
            } else {
                result[key] = clipString(value, IMPORTED_STRING_LIMIT);
            }
            continue;
        }

        if (Array.isArray(value)) {
            const filtered: unknown[] = [];
            for (const entry of value) {
                if (typeof entry === "string") {
                    // String arrays (avoid, red_flags) — drop matches.
                    // blocked_patterns also lands here but its 500-char
                    // limit is enforced by Zod, not by us.
                    const limit =
                        key === "blocked_patterns" ? 500 : IMPORTED_STRING_LIMIT;
                    const out = scrubString(entry, limit);
                    if (out !== null) filtered.push(out);
                    continue;
                }
                if (entry && typeof entry === "object") {
                    // Object array entry (interests, suggested_sources).
                    // Walk its string fields; drop the whole entry if
                    // any FORBIDDEN match — content is suspect.
                    const sub = entry as Record<string, unknown>;
                    let drop = false;
                    const cleanedSub: Record<string, unknown> = {};
                    for (const [k2, v2] of Object.entries(sub)) {
                        if (typeof v2 === "string") {
                            if (matchesForbidden(v2)) {
                                scrubbed += 1;
                                drop = true;
                                break;
                            }
                            cleanedSub[k2] = clipString(v2, IMPORTED_STRING_LIMIT);
                        } else {
                            cleanedSub[k2] = v2;
                        }
                    }
                    if (!drop) filtered.push(cleanedSub);
                    continue;
                }
                filtered.push(entry);
            }
            result[key] = filtered;
            continue;
        }

        // Numbers, booleans, nested non-array objects we don't expect
        // pass through unchanged. Zod will reject anything unrecognised.
        result[key] = value;
    }

    return { cleaned: result, scrubbed, truncated };
}

/**
 * Validates a raw YAML string pasted from ChatGPT/Claude during Path B
 * onboarding. Sequence:
 *
 *   1. yaml-parse the input. Parse failure → { ok: false, parse_error }.
 *   2. Walk every string field; apply FORBIDDEN_PATTERNS (silent strip),
 *      then truncate any string > 200 chars. Counts are returned for the
 *      review-screen banner.
 *   3. Validate the cleaned object against ImportedYamlSchema. Any shape
 *      mismatch (missing schema_version, weight out of range, empty
 *      interests list, etc.) → { ok: false, parse_error }.
 *
 * Never throws.
 */
export function validateImportedYaml(
    rawYaml: string,
): ImportedYamlValidationResult {
    let parsed: unknown;
    try {
        parsed = yamlParse(rawYaml);
    } catch (err) {
        return {
            ok: false,
            scrubbed_count: 0,
            truncated_count: 0,
            parse_error: err instanceof Error ? err.message : String(err),
        };
    }

    const { cleaned, scrubbed, truncated } = scrubAndTruncate(parsed);

    const result = ImportedYamlSchema.safeParse(cleaned);
    if (!result.success) {
        return {
            ok: false,
            scrubbed_count: scrubbed,
            truncated_count: truncated,
            parse_error: result.error.issues
                .map((i) => `${i.path.join(".")}: ${i.message}`)
                .join("; "),
        };
    }

    return {
        ok: true,
        cleaned: result.data,
        scrubbed_count: scrubbed,
        truncated_count: truncated,
    };
}
