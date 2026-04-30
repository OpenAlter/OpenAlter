// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { importedToResolvedProfile, slugifyTopicId } from './import-mapper';
import type { ImportedYaml } from '../api/client';

const MIN_VALID: ImportedYaml = {
    schema_version: 1,
    interests: [{ topic: 'post-quantum cryptography', weight: 0.9 }],
    avoid: [],
    tone: 'mixed',
    suggested_sources: [],
    blocked_patterns: [],
    red_flags: [],
};

describe('slugifyTopicId', () => {
    it('lowercases and replaces spaces with hyphens', () => {
        expect(slugifyTopicId('Post-Quantum Cryptography')).toBe(
            'post-quantum-cryptography',
        );
    });

    it('strips non-alphanumeric runs', () => {
        expect(slugifyTopicId('AI/ML research!')).toBe('ai-ml-research');
    });

    it('trims leading and trailing hyphens', () => {
        expect(slugifyTopicId('--rust--')).toBe('rust');
    });

    it('truncates to 64 chars', () => {
        const long = 'a'.repeat(80);
        expect(slugifyTopicId(long)).toHaveLength(64);
    });

    it('falls back to "topic" when stripping leaves an empty string', () => {
        expect(slugifyTopicId('!!!@@@')).toBe('topic');
    });

    it('prepends "x-" when first char is not a-z (digit case)', () => {
        const out = slugifyTopicId('5G networks');
        expect(out.startsWith('x-')).toBe(true);
        expect(out).toMatch(/^[a-z][a-z0-9-]*$/);
    });

    it('produces InterestKeySchema-compliant output for free-form names', () => {
        const out = slugifyTopicId('Évidence-based: Nutrition Science (2024)');
        expect(out).toMatch(/^[a-z][a-z0-9-]{0,63}$/);
    });
});

describe('importedToResolvedProfile — archetype_ids by source label', () => {
    it('maps chatgpt → ["imported-chatgpt"]', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'chatgpt');
        expect(r.archetype_ids).toEqual(['imported-chatgpt']);
    });

    it('maps claude → ["imported-claude"]', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'claude');
        expect(r.archetype_ids).toEqual(['imported-claude']);
    });

    it('maps other → ["imported-other"]', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'other');
        expect(r.archetype_ids).toEqual(['imported-other']);
    });

    it('sets path = "B"', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'chatgpt');
        expect(r.path).toBe('B');
    });

    it('populates import_meta with the source label and schema_version 1', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'claude');
        expect(r.import_meta).toEqual({
            source_label: 'claude',
            schema_version: 1,
        });
    });
});

describe('importedToResolvedProfile — topic mapping', () => {
    it('slugifies topic names into kebab-case ids', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                interests: [
                    { topic: 'AI / ML research', weight: 0.5 },
                    { topic: 'distributed systems', weight: 0.5 },
                ],
            },
            'chatgpt',
        );
        expect(r.topics.map((t) => t.id)).toEqual([
            'ai-ml-research',
            'distributed-systems',
        ]);
    });

    it('clamps weight to [0, 1]', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                interests: [
                    { topic: 'over', weight: 1.5 },
                    { topic: 'under', weight: -0.5 },
                ],
            },
            'chatgpt',
        );
        expect(r.topics[0].weight).toBe(1);
        expect(r.topics[1].weight).toBe(0);
    });

    it('preserves the original topic text as description', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                interests: [{ topic: 'post-quantum cryptography', weight: 0.9 }],
            },
            'chatgpt',
        );
        expect(r.topics[0].description).toBe('post-quantum cryptography');
    });

    it('leaves keywords empty (Path B does not generate them)', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'chatgpt');
        expect(r.topics[0].keywords).toEqual([]);
    });

    it('truncates to 50 topics', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                interests: Array.from({ length: 60 }, (_, i) => ({
                    topic: `topic-${i}`,
                    weight: 0.5,
                })),
            },
            'chatgpt',
        );
        expect(r.topics).toHaveLength(50);
    });
});

describe('importedToResolvedProfile — source mapping', () => {
    it('strips a leading @ from handle', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                suggested_sources: [{ handle: '@karpathy', platform: 'x' }],
            },
            'chatgpt',
        );
        expect(r.preferred_sources[0].source_id).toBe('karpathy');
        expect(r.preferred_sources[0].name).toBe('karpathy');
    });

    it('assigns priority "high" and boost 0.1 to every source', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                suggested_sources: [
                    { handle: 'AnthropicAI', platform: 'x' },
                    { handle: 'OpenAI', platform: 'x' },
                ],
            },
            'chatgpt',
        );
        for (const s of r.preferred_sources) {
            expect(s.priority).toBe('high');
            expect(s.boost).toBe(0.1);
            expect(s.source_type).toBe('account');
        }
    });

    it('defaults platform to "x" when missing', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                suggested_sources: [{ handle: 'foo', platform: '' }],
            },
            'chatgpt',
        );
        expect(r.preferred_sources[0].platform).toBe('x');
    });

    it('truncates to 40 sources', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                suggested_sources: Array.from({ length: 50 }, (_, i) => ({
                    handle: `handle-${i}`,
                    platform: 'x',
                })),
            },
            'chatgpt',
        );
        expect(r.preferred_sources).toHaveLength(40);
    });
});

describe('importedToResolvedProfile — anti_preferences and blocked_patterns', () => {
    it('passes avoid[] through to anti_preferences (truncated to 30)', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                avoid: Array.from({ length: 40 }, (_, i) => `avoid-${i}`),
            },
            'chatgpt',
        );
        expect(r.anti_preferences).toHaveLength(30);
        expect(r.anti_preferences[0]).toBe('avoid-0');
    });

    it('truncates blocked_patterns to 15', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                blocked_patterns: Array.from(
                    { length: 20 },
                    (_, i) => `pattern-${i}`,
                ),
            },
            'chatgpt',
        );
        expect(r.blocked_patterns).toHaveLength(15);
    });
});

describe('importedToResolvedProfile — red_flags routing (regression)', () => {
    it('routes red_flags into epistemic_seeds, NOT anti_preferences', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                avoid: ['celebrity gossip'],
                red_flags: ['unsourced claims', 'rage bait'],
            },
            'chatgpt',
        );
        expect(r.epistemic_seeds).toEqual(['unsourced claims', 'rage bait']);
        // anti_preferences is just `avoid`, untouched by red_flags
        expect(r.anti_preferences).toEqual(['celebrity gossip']);
    });

    it('truncates red_flags to 10', () => {
        const r = importedToResolvedProfile(
            {
                ...MIN_VALID,
                red_flags: Array.from({ length: 15 }, (_, i) => `flag-${i}`),
            },
            'chatgpt',
        );
        expect(r.epistemic_seeds).toHaveLength(10);
    });

    it('returns an empty epistemic_seeds when red_flags is missing', () => {
        const r = importedToResolvedProfile(
            { ...MIN_VALID, red_flags: [] },
            'chatgpt',
        );
        expect(r.epistemic_seeds).toEqual([]);
    });
});

describe('importedToResolvedProfile — identity passthrough', () => {
    it('omits identity_name when not provided', () => {
        const r = importedToResolvedProfile(MIN_VALID, 'chatgpt');
        expect(r.identity_name).toBeUndefined();
    });

    it('passes identity_name and self_description through verbatim', () => {
        const r = importedToResolvedProfile(
            MIN_VALID,
            'chatgpt',
            'Alex',
            'Backend engineer.',
        );
        expect(r.identity_name).toBe('Alex');
        expect(r.self_description).toBe('Backend engineer.');
    });
});
