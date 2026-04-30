// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path B — pure transforms from a validated ImportedYaml to ResolvedProfile.
 *
 * The wizard receives an ImportedYaml from POST /onboarding/validate-import
 * and pre-fills its state via these helpers. The user reviews + edits in
 * the wizard before applying. Every function here is pure — no side effects,
 * no mutation of inputs.
 */

import type {
    ArchetypeSource,
    ArchetypeTopic,
    ImportedYaml,
    ResolvedProfile,
} from '../api/client';

const TOPIC_ID_LIMIT = 64;
const MAX_TOPICS = 50;
const MAX_AVOID = 30;
const MAX_SOURCES = 40;
const MAX_BLOCKED = 15;
const MAX_EPISTEMIC = 10;

/**
 * Slugifies a free-form topic name into a kebab-case ID matching
 * InterestKeySchema (`/^[a-z][a-z0-9-]{0,63}$/`).
 *
 * Rules:
 *   1. Lowercase.
 *   2. Replace any non-alphanumeric run with a single hyphen.
 *   3. Trim leading/trailing hyphens.
 *   4. If empty after stripping, fall back to "topic".
 *   5. Ensure leading char is a-z (prepend "x-" if not).
 *   6. Truncate to 64 chars.
 */
export function slugifyTopicId(name: string): string {
    let s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    s = s.replace(/^-+|-+$/g, '');
    if (s.length === 0) s = 'topic';
    if (!/^[a-z]/.test(s)) s = `x-${s}`;
    if (s.length > TOPIC_ID_LIMIT) s = s.slice(0, TOPIC_ID_LIMIT).replace(/-+$/, '');
    // Final safety: re-collapse and re-trim if the slice produced a trailing hyphen.
    return s;
}

function clamp01(n: number): number {
    if (Number.isNaN(n) || !Number.isFinite(n)) return 0;
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
}

function stripLeadingAt(handle: string): string {
    return handle.startsWith('@') ? handle.slice(1) : handle;
}

/**
 * Maps an ImportedYaml to a ResolvedProfile per docs/path-b-prompt.md
 * "Frontend integration notes". Truncates each list to its
 * ResolvedProfileSchema cap.
 *
 * red_flags is routed to epistemic_seeds — the server merges that into
 * operator.yaml::identity.values.epistemic via the Values Engine seed path.
 * It is NOT added to anti_preferences.
 */
export function importedToResolvedProfile(
    imported: ImportedYaml,
    sourceLabel: 'chatgpt' | 'claude' | 'other',
    identityName?: string,
    selfDescription?: string,
): ResolvedProfile {
    const topics: ArchetypeTopic[] = imported.interests.slice(0, MAX_TOPICS).map(
        (i) => ({
            id: slugifyTopicId(i.topic),
            description: i.topic,
            weight: clamp01(i.weight),
            keywords: [],
        }),
    );

    const sources: ArchetypeSource[] = imported.suggested_sources
        .slice(0, MAX_SOURCES)
        .map((s) => {
            const handle = stripLeadingAt(s.handle);
            return {
                platform: s.platform || 'x',
                source_type: 'account' as const,
                source_id: handle,
                name: handle,
                priority: 'high' as const,
                boost: 0.1,
            };
        });

    return {
        archetype_ids: [`imported-${sourceLabel}`],
        ...(identityName ? { identity_name: identityName } : {}),
        self_description: selfDescription ?? '',
        topics,
        anti_preferences: imported.avoid.slice(0, MAX_AVOID),
        preferred_sources: sources,
        blocked_patterns: imported.blocked_patterns.slice(0, MAX_BLOCKED),
        tone: imported.tone,
        path: 'B',
        import_meta: {
            source_label: sourceLabel,
            schema_version: 1,
        },
        epistemic_seeds: imported.red_flags.slice(0, MAX_EPISTEMIC),
    };
}
