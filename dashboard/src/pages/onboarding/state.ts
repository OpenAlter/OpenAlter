// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Onboarding wizard state machine — v2.
 *
 * Stored in sessionStorage under `onboarding.v1.state`. Schema is versioned —
 * a SCHEMA_VERSION mismatch clears the key and restarts at Step 1.
 *
 * v2 adds:
 *   - path: which of the three onboarding flows (A skip / B import /
 *     C categories) the operator picked. null until Step 1 selection.
 *   - selectedCategoryIds: Path C — the categories the operator chose
 *     before topic aggregation.
 *   - importedProfile / importSourceLabel / scrubbed/truncated counts:
 *     Path B — the validated YAML and the validate-import metadata.
 *
 * Bumping SCHEMA_VERSION to 2 invalidates any in-flight v1 wizard state;
 * those operators restart at Step 1 (acceptable — wizard is ~5 minutes).
 */
import type {
    Archetype,
    ImportSourceLabel,
    ImportedYaml,
    ResolvedProfile,
} from '../../api/client';

export const STORAGE_KEY = 'onboarding.v1.state';
export const SCHEMA_VERSION = 2;

export type Path = 'A' | 'B' | 'C';

export interface WizardState {
    schemaVersion: number;
    step: 1 | 2 | 3 | 4 | 5 | 6;
    /**
     * Selected onboarding path. null before Step 1 picker fires.
     * @see PathPicker
     */
    path: Path | null;
    /**
     * Legacy single-archetype id, preserved for v1 → v2 migration paths
     * and for the wizard's "review" screen header. Filled from
     * archetype_ids[0] / selectedCategoryIds[0] when those are populated.
     */
    archetypeId: string | null;
    /** Path C — categories the operator selected (before topic aggregation). */
    selectedCategoryIds: string[];
    /** Path B — validated YAML payload, present after IMPORT_COMPLETE. */
    importedProfile: ImportedYaml | null;
    importSourceLabel: ImportSourceLabel | null;
    importScrubbedCount: number;
    importTruncatedCount: number;
    identityName: string;
    selfDescription: string;
    topics: ResolvedProfile['topics'];
    antiPreferences: string[];
    blockedPatterns: string[];
    preferredSources: ResolvedProfile['preferred_sources'];
    tone: 'serious' | 'casual' | 'technical' | 'mixed';
}

export const EMPTY_STATE: WizardState = {
    schemaVersion: SCHEMA_VERSION,
    step: 1,
    path: null,
    archetypeId: null,
    selectedCategoryIds: [],
    importedProfile: null,
    importSourceLabel: null,
    importScrubbedCount: 0,
    importTruncatedCount: 0,
    identityName: '',
    selfDescription: '',
    topics: [],
    antiPreferences: [],
    blockedPatterns: [],
    preferredSources: [],
    tone: 'mixed',
};

export function loadWizardState(): WizardState {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return EMPTY_STATE;
        const parsed = JSON.parse(raw) as WizardState;
        if (parsed.schemaVersion !== SCHEMA_VERSION) {
            sessionStorage.removeItem(STORAGE_KEY);
            return EMPTY_STATE;
        }
        return parsed;
    } catch {
        return EMPTY_STATE;
    }
}

export function saveWizardState(state: WizardState): void {
    try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
        // sessionStorage full / disabled — silent, wizard still works
    }
}

export function clearWizardState(): void {
    try {
        sessionStorage.removeItem(STORAGE_KEY);
    } catch {
        // ignore
    }
}

/**
 * Path A SELECT_PATH side-effect: seed the anti-slop baseline from the
 * `blank` archetype (anti_preferences, blocked_patterns, tone) so Steps 4+5
 * render with sensible defaults if the operator backs into them via the
 * Back button. archetypeId/selectedCategoryIds/importedProfile are cleared.
 */
export function seedFromBlank(state: WizardState, blank: Archetype): WizardState {
    return {
        ...state,
        path: 'A',
        archetypeId: 'blank',
        selectedCategoryIds: [],
        importedProfile: null,
        importSourceLabel: null,
        importScrubbedCount: 0,
        importTruncatedCount: 0,
        antiPreferences: [...blank.anti_preferences],
        blockedPatterns: [...blank.blocked_patterns],
        tone: blank.tone,
        // Path A explicitly skips identity (Step 2) and topic curation (Step 3),
        // so identityName/selfDescription/topics stay empty.
    };
}

/** Apply an archetype's full defaults into wizard state (legacy helper). */
export function seedFromArchetype(state: WizardState, arch: Archetype): WizardState {
    return {
        ...state,
        archetypeId: arch.id,
        selfDescription: arch.persona,
        topics: arch.topics.map((t) => ({ ...t, keywords: [...t.keywords] })),
        antiPreferences: [...arch.anti_preferences],
        blockedPatterns: [...arch.blocked_patterns],
        preferredSources: arch.preferred_sources.map((s) => ({ ...s })),
        tone: arch.tone,
    };
}

/**
 * Build the POST /apply payload from wizard state. archetype_ids resolution:
 *   - Path A → ['blank']
 *   - Path B → ['imported-${importSourceLabel}']
 *   - Path C → selectedCategoryIds (de-duped, in selection order)
 *   - null   → fallback to [archetypeId ?? 'blank'] (legacy / pre-Step-1)
 *
 * epistemic_seeds is sourced from the imported red_flags on Path B; empty
 * for Paths A and C unless the wizard adds them later.
 */
export function toResolvedProfile(state: WizardState): ResolvedProfile {
    let archetype_ids: string[];
    if (state.path === 'A') {
        archetype_ids = ['blank'];
    } else if (state.path === 'B' && state.importSourceLabel) {
        archetype_ids = [`imported-${state.importSourceLabel}`];
    } else if (state.path === 'C' && state.selectedCategoryIds.length > 0) {
        archetype_ids = [...state.selectedCategoryIds];
    } else {
        archetype_ids = [state.archetypeId ?? 'blank'];
    }

    const epistemic_seeds =
        state.path === 'B' && state.importedProfile
            ? state.importedProfile.red_flags.slice(0, 10)
            : [];

    const profile: ResolvedProfile = {
        archetype_ids,
        ...(state.identityName ? { identity_name: state.identityName } : {}),
        self_description: state.selfDescription,
        topics: state.topics,
        anti_preferences: state.antiPreferences,
        preferred_sources: state.preferredSources,
        blocked_patterns: state.blockedPatterns,
        tone: state.tone,
        ...(state.path ? { path: state.path } : {}),
        ...(epistemic_seeds.length > 0 ? { epistemic_seeds } : {}),
        ...(state.path === 'B' && state.importSourceLabel
            ? {
                  import_meta: {
                      source_label: state.importSourceLabel,
                      schema_version: 1 as const,
                  },
              }
            : {}),
    };

    return profile;
}
