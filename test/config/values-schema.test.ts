// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { parse as yamlParse } from 'yaml';
import {
    OperatorConfigSchema,
    ValuesConfigSchema,
} from '../../src/config/schemas.js';
import { DEFAULT_OPERATOR_CONFIG } from '../../src/config/defaults.js';

// ============================================================================
// Module 0 — ValuesConfigSchema Tests
// ============================================================================

describe('ValuesConfigSchema — valid data', () => {
    it('accepts empty default (backward compat)', () => {
        const result = ValuesConfigSchema.safeParse({});
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.epistemic).toEqual([]);
            expect(result.data.deliberative).toEqual([]);
            expect(result.data.ethical_boundaries).toEqual([]);
            expect(result.data.communication).toEqual([]);
        }
    });

    it('accepts full values config with 4 categories', () => {
        const config = {
            epistemic: ['Prefer peer-reviewed sources', 'Flag claims without citations'],
            deliberative: ['Show two perspectives on controversial topics'],
            ethical_boundaries: ['Never promote violence'],
            communication: ['Use formal tone'],
        };
        const result = ValuesConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.epistemic).toHaveLength(2);
            expect(result.data.deliberative).toHaveLength(1);
            expect(result.data.ethical_boundaries).toHaveLength(1);
            expect(result.data.communication).toHaveLength(1);
        }
    });

    it('accepts partial categories (only epistemic)', () => {
        const config = {
            epistemic: ['Prefer peer-reviewed sources'],
        };
        const result = ValuesConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.epistemic).toHaveLength(1);
            expect(result.data.deliberative).toEqual([]);
            expect(result.data.ethical_boundaries).toEqual([]);
            expect(result.data.communication).toEqual([]);
        }
    });
});

describe('ValuesConfigSchema — invalid data', () => {
    it('rejects value > 200 chars', () => {
        const config = {
            epistemic: ['a'.repeat(201)],
        };
        const result = ValuesConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it('rejects > 10 values per category', () => {
        const config = {
            epistemic: Array.from({ length: 11 }, (_, i) => `Value ${i + 1}`),
        };
        const result = ValuesConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it('rejects empty string value (min 1 char)', () => {
        const config = {
            epistemic: [''],
        };
        const result = ValuesConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });
});

describe('OperatorConfigSchema — identity.values backward compat', () => {
    it('operator config without identity.values parses OK', () => {
        const result = OperatorConfigSchema.safeParse(DEFAULT_OPERATOR_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            // identity section gets created with defaults
            expect(result.data.identity).toBeDefined();
            expect(result.data.identity.values.epistemic).toEqual([]);
        }
    });

    it('operator config with identity.values YAML round-trip', () => {
        const yaml = `
security:
  network_mode: local_only
  allowed_endpoints: []
models:
  l2: "llama3.2:3b"
  l3: "llama3.1:8b"
  l3_validator: null
  embedding: "nomic-embed-text"
dashboard:
  bind_address: "127.0.0.1"
  port: 3847
identity:
  values:
    epistemic:
      - "Prefer peer-reviewed sources"
      - "Flag claims without citations"
    deliberative:
      - "Show two perspectives on controversial topics"
    ethical_boundaries:
      - "Never promote violence"
    communication:
      - "Use formal tone"
`;
        const parsed = yamlParse(yaml);
        const result = OperatorConfigSchema.safeParse(parsed);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.identity.values.epistemic).toHaveLength(2);
            expect(result.data.identity.values.deliberative).toHaveLength(1);
            expect(result.data.identity.values.ethical_boundaries).toHaveLength(1);
            expect(result.data.identity.values.communication).toHaveLength(1);
        }
    });
});
