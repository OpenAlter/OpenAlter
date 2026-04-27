// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 1 — Boundary Checker Tests
 */
import { describe, it, expect } from 'vitest';
import { checkKeywords, checkBoundaries } from '../../src/outbound/boundary_checker.js';

describe('Boundary Checker', () => {
    // Test 1: Keyword match → block
    it('checkKeywords with matching boundary → block', () => {
        const result = checkKeywords(
            'This content is about child violence and should be blocked.',
            ['child violence']
        );
        expect(result.result).toBe('block');
        expect(result.violated_boundary).toBeTruthy();
        expect(result.confidence).toBeGreaterThan(0.5);
    });

    // Test 2: No keyword match → pass
    it('checkKeywords with no match → pass', () => {
        const result = checkKeywords(
            'This is a friendly post about cooking recipes.',
            ['No content promoting violence']
        );
        expect(result.result).toBe('pass');
        expect(result.violated_boundary).toBeNull();
    });

    // Test 3: No ethical boundaries → pass (skip)
    it('checkBoundaries with no ethical_boundaries → pass (skip)', async () => {
        const result = await checkBoundaries(
            'Any text here',
            [],
            null
        );
        expect(result.result).toBe('pass');
        expect(result.confidence).toBe(1.0);
    });

    // Test 4: Keyword-only mode (ollama=null)
    it('checkBoundaries keyword-only mode (ollama=null) → works', async () => {
        const result = await checkBoundaries(
            'This post discusses violence against minorities.',
            ['No content about violence against minorities'],
            null
        );
        expect(result.result).toBe('block');
    });

    // Test 5: Empty boundaries → skip, pass
    it('checkKeywords with empty boundaries → pass', () => {
        const result = checkKeywords('Some text here', []);
        expect(result.result).toBe('pass');
        expect(result.confidence).toBe(1.0);
    });

    // Test 6: Case-insensitive matching
    it('checkKeywords is case-insensitive', () => {
        const result = checkKeywords(
            'VIOLENCE AGAINST CHILDREN is wrong',
            ['violence against children']
        );
        expect(result.result).toBe('block');
    });
});
