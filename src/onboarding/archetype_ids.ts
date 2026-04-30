// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Single-read API for archetype IDs on operator.yaml::onboarding.
 *
 * The schema dual-writes archetype_ids (array, primary) and archetype_id
 * (string, legacy) so v0.4.0 instances continue to load. All read sites
 * MUST go through the helpers here so backward compatibility is one place.
 */

export const RESERVED_ARCHETYPE_IDS = {
    /** Path A target: minimal anti-slop baseline. Has matching YAML. */
    BLANK: "blank",
    /** Path B sentinels: no YAML, labels-only for audit and Settings UI. */
    IMPORTED_CHATGPT: "imported-chatgpt",
    IMPORTED_CLAUDE: "imported-claude",
    IMPORTED_OTHER: "imported-other",
} as const;

export type ReservedArchetypeId =
    (typeof RESERVED_ARCHETYPE_IDS)[keyof typeof RESERVED_ARCHETYPE_IDS];

/**
 * Structural type matching OperatorConfig's onboarding section. Kept loose
 * to avoid a circular import — the Zod schema defaults make all fields safe
 * to read, but at runtime we may receive either the v0.4.0 shape (only
 * archetype_id) or the new shape (archetype_ids + archetype_id).
 */
export interface OperatorConfigLike {
    onboarding?: {
        archetype_ids?: string[];
        archetype_id?: string | null;
        completed_at?: string | null;
        path?: "A" | "B" | "C" | null;
    };
}

/**
 * Returns the array of archetype IDs applied during onboarding.
 * Falls back to the legacy single field for v0.4.0 instances.
 * Returns empty array if onboarding has never completed.
 */
export function getArchetypeIds(operator: OperatorConfigLike): string[] {
    const ids = operator.onboarding?.archetype_ids ?? [];
    if (ids.length > 0) return ids;
    const legacy = operator.onboarding?.archetype_id;
    return legacy ? [legacy] : [];
}

/**
 * Returns the primary archetype ID (first in array, or legacy field).
 * Returns null if onboarding has never completed.
 */
export function getPrimaryArchetypeId(
    operator: OperatorConfigLike,
): string | null {
    const ids = getArchetypeIds(operator);
    return ids[0] ?? null;
}

/** True if the operator's onboarding came from any Path B import sentinel. */
export function isImportedProfile(operator: OperatorConfigLike): boolean {
    const id = getPrimaryArchetypeId(operator);
    if (!id) return false;
    return (
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_CHATGPT ||
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_CLAUDE ||
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_OTHER
    );
}

/** True if the given ID is a Path B sentinel (no YAML to validate against). */
export function isPathBSentinel(id: string): boolean {
    return (
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_CHATGPT ||
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_CLAUDE ||
        id === RESERVED_ARCHETYPE_IDS.IMPORTED_OTHER
    );
}
