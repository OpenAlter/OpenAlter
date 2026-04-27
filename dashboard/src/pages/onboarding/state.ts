// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — onboarding wizard state.
 *
 * Stored in sessionStorage under `onboarding.v1.state`. Schema is versioned —
 * a mismatch clears the key and restarts at Step 1, per R-6 of the plan.
 */
import type { Archetype, ResolvedProfile } from '../../api/client';

export const STORAGE_KEY = 'onboarding.v1.state';
export const SCHEMA_VERSION = 1;

export interface WizardState {
    schemaVersion: number;
    step: 1 | 2 | 3 | 4 | 5 | 6;
    archetypeId: string | null;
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
    archetypeId: null,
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

/** Apply an archetype's defaults into wizard state (Step 2 transition). */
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

export function toResolvedProfile(state: WizardState): ResolvedProfile {
    return {
        archetype_id: state.archetypeId ?? 'blank',
        ...(state.identityName ? { identity_name: state.identityName } : {}),
        self_description: state.selfDescription,
        topics: state.topics,
        anti_preferences: state.antiPreferences,
        preferred_sources: state.preferredSources,
        blocked_patterns: state.blockedPatterns,
        tone: state.tone,
    };
}
