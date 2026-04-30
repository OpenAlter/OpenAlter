// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import {
    categoriesToResolvedProfile,
    mergeAntiPreferences,
    mergeBlockedPatterns,
    mergePreferredSources,
    mergeTone,
    mergeTopicsFromCategories,
} from './category-merger';
import type { Archetype, ArchetypeSource, ArchetypeTopic } from '../api/client';

function topic(
    id: string,
    weight = 0.5,
    keywords: string[] = [],
): ArchetypeTopic {
    return { id, description: `desc of ${id}`, weight, keywords };
}

function source(
    source_id: string,
    priority: ArchetypeSource['priority'] = 'medium',
    boost = 0.1,
    platform = 'x',
): ArchetypeSource {
    return {
        platform,
        source_type: 'account',
        source_id,
        name: source_id,
        priority,
        boost,
    };
}

function archetype(overrides: Partial<Archetype>): Archetype {
    return {
        id: 'cat',
        display_name: 'Cat',
        icon: '🐱',
        description: 'desc',
        persona: '',
        topics: [],
        anti_preferences: [],
        preferred_sources: [],
        blocked_patterns: [],
        tone: 'mixed',
        ...overrides,
    };
}

// ============================================================================
// mergeTopicsFromCategories
// ============================================================================

describe('mergeTopicsFromCategories', () => {
    it('returns empty array for empty input', () => {
        expect(mergeTopicsFromCategories([])).toEqual([]);
    });

    it('deduplicates topics that share an id, keeping the higher weight', () => {
        const cats = [
            archetype({ id: 'a', topics: [topic('shared', 0.4)] }),
            archetype({ id: 'b', topics: [topic('shared', 0.9)] }),
        ];
        const r = mergeTopicsFromCategories(cats);
        expect(r).toHaveLength(1);
        expect(r[0].weight).toBe(0.9);
    });

    it('keeps original keywords intact (no leak between categories)', () => {
        const cats = [
            archetype({
                id: 'a',
                topics: [topic('shared', 0.5, ['from-a'])],
            }),
        ];
        const r = mergeTopicsFromCategories(cats);
        expect(r[0].keywords).toEqual(['from-a']);
        // mutating the result should not affect the input
        r[0].keywords.push('mutated');
        expect(cats[0].topics[0].keywords).toEqual(['from-a']);
    });

    it('truncates to 50 topics, dropping lowest-weight first', () => {
        const cats = [
            archetype({
                id: 'big',
                topics: Array.from({ length: 60 }, (_, i) =>
                    topic(`t-${i}`, i / 60),
                ),
            }),
        ];
        const r = mergeTopicsFromCategories(cats);
        expect(r).toHaveLength(50);
        // The dropped ones are the 10 lowest-weight (t-0..t-9)
        const ids = r.map((t) => t.id);
        for (let i = 0; i < 10; i++) {
            expect(ids).not.toContain(`t-${i}`);
        }
    });

    it('combines topics across multiple categories', () => {
        const cats = [
            archetype({ id: 'a', topics: [topic('one'), topic('two')] }),
            archetype({ id: 'b', topics: [topic('three')] }),
        ];
        const r = mergeTopicsFromCategories(cats);
        expect(r.map((t) => t.id).sort()).toEqual(['one', 'three', 'two']);
    });
});

// ============================================================================
// mergeAntiPreferences
// ============================================================================

describe('mergeAntiPreferences', () => {
    it('returns empty array for empty input', () => {
        expect(mergeAntiPreferences([])).toEqual([]);
    });

    it('case-insensitive dedup, keeping the first canonical casing seen', () => {
        const cats = [
            archetype({ id: 'a', anti_preferences: ['Engagement Bait'] }),
            archetype({ id: 'b', anti_preferences: ['engagement bait'] }),
        ];
        expect(mergeAntiPreferences(cats)).toEqual(['Engagement Bait']);
    });

    it('preserves insertion order', () => {
        const cats = [
            archetype({ id: 'a', anti_preferences: ['first', 'second'] }),
            archetype({ id: 'b', anti_preferences: ['third'] }),
        ];
        expect(mergeAntiPreferences(cats)).toEqual(['first', 'second', 'third']);
    });

    it('truncates to 30 entries', () => {
        const cats = [
            archetype({
                id: 'a',
                anti_preferences: Array.from(
                    { length: 40 },
                    (_, i) => `entry-${i}`,
                ),
            }),
        ];
        expect(mergeAntiPreferences(cats)).toHaveLength(30);
    });
});

// ============================================================================
// mergePreferredSources
// ============================================================================

describe('mergePreferredSources', () => {
    it('returns empty array for empty input', () => {
        expect(mergePreferredSources([])).toEqual([]);
    });

    it('dedups by (platform, source_id) tuple', () => {
        const cats = [
            archetype({ id: 'a', preferred_sources: [source('foo')] }),
            archetype({ id: 'b', preferred_sources: [source('foo')] }),
        ];
        expect(mergePreferredSources(cats)).toHaveLength(1);
    });

    it('keeps the higher priority on conflict', () => {
        const cats = [
            archetype({
                id: 'a',
                preferred_sources: [source('foo', 'low', 0.1)],
            }),
            archetype({
                id: 'b',
                preferred_sources: [source('foo', 'high', 0.05)],
            }),
        ];
        const [merged] = mergePreferredSources(cats);
        expect(merged.priority).toBe('high');
    });

    it('keeps the higher boost on conflict', () => {
        const cats = [
            archetype({
                id: 'a',
                preferred_sources: [source('foo', 'high', 0.05)],
            }),
            archetype({
                id: 'b',
                preferred_sources: [source('foo', 'high', 0.2)],
            }),
        ];
        const [merged] = mergePreferredSources(cats);
        expect(merged.boost).toBe(0.2);
    });

    it('treats different platforms as distinct entries', () => {
        const cats = [
            archetype({
                id: 'a',
                preferred_sources: [source('foo', 'high', 0.1, 'x')],
            }),
            archetype({
                id: 'b',
                preferred_sources: [source('foo', 'high', 0.1, 'youtube')],
            }),
        ];
        expect(mergePreferredSources(cats)).toHaveLength(2);
    });

    it('truncates to 40 entries', () => {
        const cats = [
            archetype({
                id: 'a',
                preferred_sources: Array.from({ length: 50 }, (_, i) =>
                    source(`s-${i}`),
                ),
            }),
        ];
        expect(mergePreferredSources(cats)).toHaveLength(40);
    });

    it("`never_filter` priority outranks `high`", () => {
        const cats = [
            archetype({
                id: 'a',
                preferred_sources: [source('foo', 'high')],
            }),
            archetype({
                id: 'b',
                preferred_sources: [source('foo', 'never_filter')],
            }),
        ];
        const [merged] = mergePreferredSources(cats);
        expect(merged.priority).toBe('never_filter');
    });
});

// ============================================================================
// mergeBlockedPatterns
// ============================================================================

describe('mergeBlockedPatterns', () => {
    it('returns empty array for empty input', () => {
        expect(mergeBlockedPatterns([])).toEqual([]);
    });

    it('exact-match dedup', () => {
        const cats = [
            archetype({ id: 'a', blocked_patterns: ['follow for follow'] }),
            archetype({ id: 'b', blocked_patterns: ['follow for follow'] }),
        ];
        expect(mergeBlockedPatterns(cats)).toEqual(['follow for follow']);
    });

    it('case-sensitive (unlike anti_preferences)', () => {
        const cats = [
            archetype({ id: 'a', blocked_patterns: ['Follow Me'] }),
            archetype({ id: 'b', blocked_patterns: ['follow me'] }),
        ];
        expect(mergeBlockedPatterns(cats)).toHaveLength(2);
    });

    it('truncates to 15 entries', () => {
        const cats = [
            archetype({
                id: 'a',
                blocked_patterns: Array.from(
                    { length: 20 },
                    (_, i) => `pattern-${i}`,
                ),
            }),
        ];
        expect(mergeBlockedPatterns(cats)).toHaveLength(15);
    });
});

// ============================================================================
// mergeTone
// ============================================================================

describe('mergeTone', () => {
    it('returns "mixed" for empty input', () => {
        expect(mergeTone([])).toBe('mixed');
    });

    it('returns the unanimous tone when all categories agree', () => {
        const cats = [
            archetype({ id: 'a', tone: 'technical' }),
            archetype({ id: 'b', tone: 'technical' }),
        ];
        expect(mergeTone(cats)).toBe('technical');
    });

    it('returns "mixed" when categories disagree', () => {
        const cats = [
            archetype({ id: 'a', tone: 'technical' }),
            archetype({ id: 'b', tone: 'casual' }),
        ];
        expect(mergeTone(cats)).toBe('mixed');
    });
});

// ============================================================================
// categoriesToResolvedProfile
// ============================================================================

describe('categoriesToResolvedProfile', () => {
    it('handles empty categories without throwing, sets path "C"', () => {
        const r = categoriesToResolvedProfile([]);
        expect(r.path).toBe('C');
        expect(r.archetype_ids).toEqual([]);
        expect(r.topics).toEqual([]);
        expect(r.anti_preferences).toEqual([]);
        expect(r.preferred_sources).toEqual([]);
        expect(r.blocked_patterns).toEqual([]);
        expect(r.tone).toBe('mixed');
    });

    it('builds archetype_ids from category ids in selection order', () => {
        const cats = [
            archetype({ id: 'science-research' }),
            archetype({ id: 'technology' }),
        ];
        const r = categoriesToResolvedProfile(cats);
        expect(r.archetype_ids).toEqual(['science-research', 'technology']);
    });

    it('sets identity_name when provided, omits otherwise', () => {
        const cats = [archetype({ id: 'technology' })];
        expect(categoriesToResolvedProfile(cats, 'Alex').identity_name).toBe(
            'Alex',
        );
        expect(
            categoriesToResolvedProfile(cats).identity_name,
        ).toBeUndefined();
    });

    it('passes self_description through verbatim', () => {
        const r = categoriesToResolvedProfile(
            [archetype({ id: 'technology' })],
            undefined,
            'Backend engineer.',
        );
        expect(r.self_description).toBe('Backend engineer.');
    });
});
