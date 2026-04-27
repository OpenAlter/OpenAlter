// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { ValuesEngine } from '../../src/values/engine.js';
import type { RawValuesConfig } from '../../src/types/values.js';

// ============================================================================
// Module 1 — Engine Tests
// ============================================================================

const FULL_CONFIG: RawValuesConfig = {
    epistemic: ['Prefer peer-reviewed sources', 'Flag claims without citations'],
    deliberative: ['Show two perspectives on controversial topics'],
    ethical_boundaries: ['Never promote violence', 'No hate speech'],
    communication: ['Use formal tone', 'Be concise'],
};

describe('ValuesEngine — getL2Fragment', () => {
    it('contains <epistemic> only', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const l2 = engine.getL2Fragment();
        expect(l2).toContain('<operator_values>');
        expect(l2).toContain('<epistemic>');
        expect(l2).toContain('- Prefer peer-reviewed sources');
        expect(l2).toContain('</epistemic>');
        expect(l2).toContain('</operator_values>');

        // Must NOT contain other categories
        expect(l2).not.toContain('<deliberative>');
        expect(l2).not.toContain('<ethical_boundaries>');
        expect(l2).not.toContain('<communication>');
    });
});

describe('ValuesEngine — getL3Fragment', () => {
    it('contains epistemic + deliberative + ethical_boundaries', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const l3 = engine.getL3Fragment();
        expect(l3).toContain('<operator_values>');
        expect(l3).toContain('<epistemic>');
        expect(l3).toContain('<deliberative>');
        expect(l3).toContain('<ethical_boundaries>');
        expect(l3).toContain('</operator_values>');
    });

    it('contains HARD BLOCK prefix in ethical_boundaries', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const l3 = engine.getL3Fragment();
        expect(l3).toContain('HARD BLOCK - following content must never be promoted:');
        expect(l3).toContain('- Never promote violence');
    });

    it('does NOT contain <communication>', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const l3 = engine.getL3Fragment();
        expect(l3).not.toContain('<communication>');
        expect(l3).not.toContain('Use formal tone');
    });
});

describe('ValuesEngine — getCommentFragment', () => {
    it('contains communication + ethical_boundaries', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const comment = engine.getCommentFragment();
        expect(comment).toContain('<communication>');
        expect(comment).toContain('- Use formal tone');
        expect(comment).toContain('<ethical_boundaries>');
        expect(comment).toContain('HARD BLOCK');

        // Must NOT contain epistemic or deliberative
        expect(comment).not.toContain('<epistemic>');
        expect(comment).not.toContain('<deliberative>');
    });
});

describe('ValuesEngine — empty config (backward compat)', () => {
    it('all fragments return empty string when no values', () => {
        const engine = new ValuesEngine();
        engine.loadValues(undefined);

        expect(engine.getL2Fragment()).toBe('');
        expect(engine.getL3Fragment()).toBe('');
        expect(engine.getCommentFragment()).toBe('');
        expect(engine.getEthicalBoundaries()).toEqual([]);
        expect(engine.getAppliedCategories()).toEqual([]);
    });

    it('all fragments return empty string for empty arrays', () => {
        const engine = new ValuesEngine();
        engine.loadValues({
            epistemic: [],
            deliberative: [],
            ethical_boundaries: [],
            communication: [],
        });

        expect(engine.getL2Fragment()).toBe('');
        expect(engine.getL3Fragment()).toBe('');
        expect(engine.getCommentFragment()).toBe('');
    });
});

describe('ValuesEngine — partial config', () => {
    it('only epistemic → L2 populated, L3 has only epistemic, comment empty', () => {
        const engine = new ValuesEngine();
        engine.loadValues({
            epistemic: ['Prefer primary sources'],
            deliberative: [],
            ethical_boundaries: [],
            communication: [],
        });

        expect(engine.getL2Fragment()).toContain('<epistemic>');
        expect(engine.getL3Fragment()).toContain('<epistemic>');
        expect(engine.getL3Fragment()).not.toContain('<deliberative>');
        expect(engine.getCommentFragment()).toBe('');
    });
});

describe('ValuesEngine — getAppliedCategories', () => {
    it('returns only non-empty categories', () => {
        const engine = new ValuesEngine();
        engine.loadValues({
            epistemic: ['Value A'],
            deliberative: [],
            ethical_boundaries: ['Value B'],
            communication: [],
        });

        const cats = engine.getAppliedCategories();
        expect(cats).toContain('epistemic');
        expect(cats).toContain('ethical_boundaries');
        expect(cats).not.toContain('deliberative');
        expect(cats).not.toContain('communication');
        expect(cats).toHaveLength(2);
    });
});

describe('ValuesEngine — getEthicalBoundaries', () => {
    it('returns raw ethical boundary strings', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const boundaries = engine.getEthicalBoundaries();
        expect(boundaries).toEqual(['Never promote violence', 'No hate speech']);
    });
});

describe('ValuesEngine — caching', () => {
    it('compiled values are cached (loadValues twice → same content)', () => {
        const engine = new ValuesEngine();
        engine.loadValues(FULL_CONFIG);

        const l2First = engine.getL2Fragment();
        const l3First = engine.getL3Fragment();

        // Load again with same values — should still work
        engine.loadValues(FULL_CONFIG);
        expect(engine.getL2Fragment()).toBe(l2First);
        expect(engine.getL3Fragment()).toBe(l3First);
    });

    it('returns empty before loadValues is called', () => {
        const engine = new ValuesEngine();
        expect(engine.getL2Fragment()).toBe('');
        expect(engine.getL3Fragment()).toBe('');
        expect(engine.getCommentFragment()).toBe('');
        expect(engine.getEthicalBoundaries()).toEqual([]);
        expect(engine.getAppliedCategories()).toEqual([]);
    });
});
