// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path C — pure transforms aggregating multiple selected category archetypes
 * into a single ResolvedProfile-shaped seed for the wizard.
 *
 * Each function is pure. Input archetypes come from
 * GET /api/v1/onboarding/archetypes; the wizard filters out `blank` and
 * any imported-* sentinels before passing the list here.
 */

import type {
    Archetype,
    ArchetypeSource,
    ArchetypeTopic,
    ResolvedProfile,
} from '../api/client';

const MAX_TOPICS = 50;
const MAX_ANTI = 30;
const MAX_SOURCES = 40;
const MAX_BLOCKED = 15;

/**
 * Merge topics from multiple categories. Dedups by topic.id; on collision
 * the higher weight wins (operator can adjust in the wizard). Truncates
 * to MAX_TOPICS, dropping the lowest-weight entries first.
 */
export function mergeTopicsFromCategories(
    categories: readonly Archetype[],
): ArchetypeTopic[] {
    const byId = new Map<string, ArchetypeTopic>();
    for (const cat of categories) {
        for (const t of cat.topics) {
            const prior = byId.get(t.id);
            if (!prior || prior.weight < t.weight) {
                byId.set(t.id, {
                    id: t.id,
                    description: t.description,
                    weight: t.weight,
                    keywords: [...t.keywords],
                });
            }
        }
    }
    const all = Array.from(byId.values());
    if (all.length <= MAX_TOPICS) return all;
    // Drop lowest-weight entries first.
    return all
        .sort((a, b) => b.weight - a.weight)
        .slice(0, MAX_TOPICS);
}

/**
 * Case-insensitive set-union dedup of anti_preferences across categories.
 * Keeps the first canonical casing seen.
 */
export function mergeAntiPreferences(
    categories: readonly Archetype[],
): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const cat of categories) {
        for (const ap of cat.anti_preferences) {
            const key = ap.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(ap);
        }
    }
    return out.slice(0, MAX_ANTI);
}

const PRIORITY_RANK: Record<ArchetypeSource['priority'], number> = {
    never_filter: 3,
    high: 2,
    medium: 1,
    low: 0,
};

/**
 * Merge preferred_sources by (platform, source_id) tuple. On collision,
 * keeps the entry with the higher priority and the maximum boost. The
 * `name` field is taken from whichever entry won the priority comparison.
 */
export function mergePreferredSources(
    categories: readonly Archetype[],
): ArchetypeSource[] {
    const byKey = new Map<string, ArchetypeSource>();
    for (const cat of categories) {
        for (const s of cat.preferred_sources) {
            const key = `${s.platform}:${s.source_id}`;
            const prior = byKey.get(key);
            if (!prior) {
                byKey.set(key, { ...s });
                continue;
            }
            const winner =
                PRIORITY_RANK[s.priority] >= PRIORITY_RANK[prior.priority]
                    ? s
                    : prior;
            byKey.set(key, {
                ...winner,
                boost: Math.max(prior.boost, s.boost),
            });
        }
    }
    return Array.from(byKey.values()).slice(0, MAX_SOURCES);
}

/**
 * Exact-string set-union of blocked_patterns. Order preserved by first
 * appearance.
 */
export function mergeBlockedPatterns(
    categories: readonly Archetype[],
): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const cat of categories) {
        for (const p of cat.blocked_patterns) {
            if (seen.has(p)) continue;
            seen.add(p);
            out.push(p);
        }
    }
    return out.slice(0, MAX_BLOCKED);
}

/**
 * Resolves a single tone from multiple categories. If all categories
 * agree, return that tone; otherwise return "mixed" (no forced bias).
 */
export function mergeTone(
    categories: readonly Archetype[],
): 'serious' | 'casual' | 'technical' | 'mixed' {
    if (categories.length === 0) return 'mixed';
    const first = categories[0].tone;
    for (const cat of categories.slice(1)) {
        if (cat.tone !== first) return 'mixed';
    }
    return first;
}

/**
 * Convenience: merges everything into a partial ResolvedProfile shape the
 * wizard can hand to Steps 4–6 for editing. self_description defaults to
 * empty so the operator fills it in Step 2.
 */
export function categoriesToResolvedProfile(
    categories: readonly Archetype[],
    identityName?: string,
    selfDescription?: string,
): ResolvedProfile {
    return {
        archetype_ids: categories.map((c) => c.id),
        ...(identityName ? { identity_name: identityName } : {}),
        self_description: selfDescription ?? '',
        topics: mergeTopicsFromCategories(categories),
        anti_preferences: mergeAntiPreferences(categories),
        preferred_sources: mergePreferredSources(categories),
        blocked_patterns: mergeBlockedPatterns(categories),
        tone: mergeTone(categories),
        path: 'C',
    };
}
