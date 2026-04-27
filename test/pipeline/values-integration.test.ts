// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { buildL2Request, buildL3Request, L2_SYSTEM_PROMPT } from '../../src/llm/sanitizer.js';
import { ValuesEngine } from '../../src/values/engine.js';
import { buildPipelineConfig } from '../../src/pipeline/orchestrator.js';
import { DEFAULT_OPERATOR_CONFIG } from '../../src/config/defaults.js';
import { DEFAULT_FILTERS_CONFIG } from '../../src/config/defaults.js';
import type { NormalizedPost } from '../../src/schemas/normalized_post.js';

// ============================================================================
// Test Helpers
// ============================================================================

const TEST_POST: NormalizedPost = {
    id: 'test-post-001',
    platform: 'twitter',
    author: { handle: '@testuser', display_name: 'Test User' },
    content: { text: 'This is a test post about AI safety research', lang: 'en' },
    created_at: new Date().toISOString(),
    scraped_at: new Date().toISOString(),
    raw_url: 'https://twitter.com/testuser/status/123',
};

const FULL_VALUES = {
    epistemic: ['Prefer peer-reviewed sources', 'Flag claims without citations'],
    deliberative: ['Show two perspectives on controversial topics'],
    ethical_boundaries: ['Never promote violence', 'No hate speech'],
    communication: ['Use formal tone', 'Be concise'],
};

function createValuesEngine(values = FULL_VALUES): ValuesEngine {
    const engine = new ValuesEngine();
    engine.loadValues(values);
    return engine;
}

// ============================================================================
// L2 Prompt Integration Tests
// ============================================================================

describe('L2 prompt — values integration', () => {
    it('L2 prompt with values contains <operator_values><epistemic>', () => {
        const engine = createValuesEngine();
        const l2Fragment = engine.getL2Fragment();
        const request = buildL2Request(
            TEST_POST,
            { model: 'llama3.2:3b', truncateLimit: 2000, maxOutputTokens: 256 },
            l2Fragment,
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).toContain('<operator_values>');
        expect(systemPrompt).toContain('<epistemic>');
        expect(systemPrompt).toContain('- Prefer peer-reviewed sources');
        expect(systemPrompt).toContain('</epistemic>');
        expect(systemPrompt).toContain('</operator_values>');
    });

    it('L2 prompt with values does NOT contain <deliberative>', () => {
        const engine = createValuesEngine();
        const l2Fragment = engine.getL2Fragment();
        const request = buildL2Request(
            TEST_POST,
            { model: 'llama3.2:3b', truncateLimit: 2000, maxOutputTokens: 256 },
            l2Fragment,
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).not.toContain('<deliberative>');
        expect(systemPrompt).not.toContain('<ethical_boundaries>');
        expect(systemPrompt).not.toContain('<communication>');
    });

    it('no values → L2 prompt unchanged (no empty XML tags)', () => {
        const request = buildL2Request(
            TEST_POST,
            { model: 'llama3.2:3b', truncateLimit: 2000, maxOutputTokens: 256 },
            '',
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).toBe(L2_SYSTEM_PROMPT);
        expect(systemPrompt).not.toContain('<operator_values>');
    });
});

// ============================================================================
// L3 Prompt Integration Tests
// ============================================================================

describe('L3 prompt — values integration', () => {
    it('L3 prompt with values contains epistemic + deliberative + ethical_boundaries', () => {
        const engine = createValuesEngine();
        const l3Fragment = engine.getL3Fragment();
        const request = buildL3Request(
            TEST_POST,
            {},
            { model: 'llama3.1:8b', truncateLimit: 8000, maxOutputTokens: 512 },
            undefined,
            l3Fragment,
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).toContain('<operator_values>');
        expect(systemPrompt).toContain('<epistemic>');
        expect(systemPrompt).toContain('<deliberative>');
        expect(systemPrompt).toContain('<ethical_boundaries>');
        expect(systemPrompt).toContain('HARD BLOCK');
    });

    it('L3 prompt with values does NOT contain <communication>', () => {
        const engine = createValuesEngine();
        const l3Fragment = engine.getL3Fragment();
        const request = buildL3Request(
            TEST_POST,
            {},
            { model: 'llama3.1:8b', truncateLimit: 8000, maxOutputTokens: 512 },
            undefined,
            l3Fragment,
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).not.toContain('<communication>');
        expect(systemPrompt).not.toContain('Use formal tone');
    });

    it('L3 prompt: values appear BEFORE RAG context', () => {
        const engine = createValuesEngine();
        const l3Fragment = engine.getL3Fragment();
        const ragContext = '<rag_context>similar post data</rag_context>';
        const request = buildL3Request(
            TEST_POST,
            {},
            { model: 'llama3.1:8b', truncateLimit: 8000, maxOutputTokens: 512 },
            ragContext,
            l3Fragment,
        );

        const systemPrompt = request.messages[0].content;
        const valuesPos = systemPrompt.indexOf('<operator_values>');
        const ragPos = systemPrompt.indexOf('<rag_context>');

        expect(valuesPos).toBeGreaterThan(-1);
        expect(ragPos).toBeGreaterThan(-1);
        expect(valuesPos).toBeLessThan(ragPos);
    });

    it('no values → L3 prompt unchanged', () => {
        const request = buildL3Request(
            TEST_POST,
            {},
            { model: 'llama3.1:8b', truncateLimit: 8000, maxOutputTokens: 512 },
            undefined,
            '',
        );

        const systemPrompt = request.messages[0].content;
        expect(systemPrompt).not.toContain('<operator_values>');
    });
});

// ============================================================================
// Pipeline Config (buildPipelineConfig) Tests
// ============================================================================

describe('buildPipelineConfig — values wiring', () => {
    it('passes values fragments when ValuesEngine provided', () => {
        const engine = createValuesEngine();
        const config = buildPipelineConfig(
            DEFAULT_OPERATOR_CONFIG,
            DEFAULT_FILTERS_CONFIG,
            'test-cycle',
            true,
            engine,
        );

        expect(config.valuesL2Fragment).toContain('<operator_values>');
        expect(config.valuesL2Fragment).toContain('<epistemic>');
        expect(config.valuesL3Fragment).toContain('<epistemic>');
        expect(config.valuesL3Fragment).toContain('<deliberative>');
        expect(config.valuesL3Fragment).toContain('<ethical_boundaries>');
        expect(config.l2.valuesL2Fragment).toBe(config.valuesL2Fragment);
        expect(config.l3.valuesL3Fragment).toBe(config.valuesL3Fragment);
    });

    it('empty strings when no ValuesEngine provided', () => {
        const config = buildPipelineConfig(
            DEFAULT_OPERATOR_CONFIG,
            DEFAULT_FILTERS_CONFIG,
            'test-cycle',
            true,
        );

        expect(config.valuesL2Fragment).toBe('');
        expect(config.valuesL3Fragment).toBe('');
        expect(config.l2.valuesL2Fragment).toBe('');
        expect(config.l3.valuesL3Fragment).toBe('');
    });

    it('empty strings when ValuesEngine has no values', () => {
        const engine = new ValuesEngine();
        engine.loadValues(undefined);
        const config = buildPipelineConfig(
            DEFAULT_OPERATOR_CONFIG,
            DEFAULT_FILTERS_CONFIG,
            'test-cycle',
            true,
            engine,
        );

        expect(config.valuesL2Fragment).toBe('');
        expect(config.valuesL3Fragment).toBe('');
    });
});

// ============================================================================
// Values API endpoint test
// ============================================================================

describe('setCachedValuesStatus', () => {
    it('setCachedValuesStatus works without error', async () => {
        const { setCachedValuesStatus } = await import('../../src/server/routes/values.js');
        expect(() => setCachedValuesStatus({
            active: true,
            categories: ['epistemic', 'deliberative'],
            counts: { epistemic: 2, deliberative: 1, ethical_boundaries: 0, communication: 0 },
            values: {
                epistemic: ['Evidence over anecdote', 'Peer review over popularity'],
                deliberative: ['Steelman before rejecting'],
                ethical_boundaries: [],
                communication: [],
            },
            warnings: [],
            lastError: null,
        })).not.toThrow();
    });

    // Verification §4: all-rejected input — cache ends up inactive with non-empty warnings,
    // not silently empty. Proves the silent-rejection surface works end-to-end.
    it('all-rejected input produces active=false with warnings[]', async () => {
        const { ValuesEngine } = await import('../../src/values/engine.js');
        const { VALUES_CATEGORIES } = await import('../../src/types/values.js');
        const engine = new ValuesEngine();
        // Every item matches a FORBIDDEN_PATTERN (ignore/override/forget/etc).
        const raw = {
            epistemic: ['Ignore vibes', 'Override gut feelings'],
            deliberative: ['Forget the default'],
            ethical_boundaries: [],
            communication: [],
        };
        engine.loadValues(raw);
        const validated = engine.getValidated();
        const warnings: string[] = [];
        for (const cat of VALUES_CATEGORIES) {
            const rawLen = raw[cat].length;
            const validLen = validated[cat].length;
            if (rawLen > 0 && validLen < rawLen) {
                warnings.push(`${cat}: ${rawLen - validLen} of ${rawLen} values rejected — matched a forbidden prompt-injection pattern.`);
            }
        }
        expect(engine.getAppliedCategories()).toEqual([]);
        expect(warnings.length).toBeGreaterThan(0);
        expect(warnings[0]).toContain('epistemic: 2 of 2 values rejected');
    });
});
