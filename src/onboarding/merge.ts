// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — merge strategy helpers.
 *
 * Pure functions with no external dependencies. The applier drives these
 * to produce new config drafts; it never mutates existing config state
 * in place. All helpers preserve insertion order and are idempotent.
 *
 * See §8 of the Shell 17 plan for the matrix these implement.
 */

import type { InterestSchema } from "../config/schemas.js";
import { z } from "zod";
import type { ArchetypeTopicSchema } from "./schema.js";

type Interest = z.infer<typeof InterestSchema>;
type ArchetypeTopic = z.infer<typeof ArchetypeTopicSchema>;

/**
 * Union-merge two string arrays. Preserves the insertion order of `existing`,
 * then appends entries from `additions` that aren't already present.
 *
 * Returns the result plus the subset of `additions` that were actually added,
 * so the caller can INSERT tagged seed rows only for the new entries.
 */
export function mergeStringSet(
    existing: readonly string[],
    additions: readonly string[],
): { result: string[]; added: string[] } {
    const seen = new Set(existing);
    const added: string[] = [];
    const result = existing.slice();
    for (const item of additions) {
        if (seen.has(item)) continue;
        seen.add(item);
        result.push(item);
        added.push(item);
    }
    return { result, added };
}

/**
 * Upsert archetype topics into an existing interests record.
 *
 * For each incoming topic:
 *   - If the id doesn't exist → insert (NEW entry, tagged as seed)
 *   - If the id exists → overwrite description/weight, union-merge keywords.
 *     This intentionally overwrites operator edits to topics the archetype
 *     owns — documented in §8 of the plan, warned in the Step-3 UI.
 *
 * `upsertedKeys` lists the keys where a new row was inserted (not the overwrite
 * keys) — tagged seed rows go in for these only.
 */
export function mergeInterestsRecord(
    existing: Readonly<Record<string, Interest>>,
    topics: readonly ArchetypeTopic[],
): { result: Record<string, Interest>; upsertedKeys: string[] } {
    const result: Record<string, Interest> = { ...existing };
    const upsertedKeys: string[] = [];

    for (const t of topics) {
        const prior = result[t.id];
        if (prior == null) {
            upsertedKeys.push(t.id);
            result[t.id] = {
                description: t.description,
                weight: t.weight,
                keywords: t.keywords.slice(),
            };
            continue;
        }
        const merged = mergeStringSet(prior.keywords ?? [], t.keywords);
        result[t.id] = {
            description: t.description,
            weight: t.weight,
            keywords: merged.result,
        };
    }

    return { result, upsertedKeys };
}

/**
 * Tone → communication values fragment (resolves D-16 / V2).
 * Returns the canonical value-array entries that a given tone implies.
 * Empty for tone="mixed" — by design, no forced bias.
 */
export function toneToCommunicationValues(
    tone: "serious" | "casual" | "technical" | "mixed",
): string[] {
    switch (tone) {
        case "serious":
            return ["measured and analytical", "avoid hype"];
        case "casual":
            return ["conversational and direct"];
        case "technical":
            return ["precise technical language", "cite sources when making claims"];
        case "mixed":
            return [];
    }
}
