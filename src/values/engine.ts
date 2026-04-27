// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 1 — Values Engine
 * @module values/engine
 *
 * Core Values Engine: loads operator values from config, validates them,
 * compiles to XML fragments, and caches in memory. Called ONCE at startup.
 *
 * Category isolation:
 * - L2: epistemic only
 * - L3: epistemic + deliberative + ethical_boundaries
 * - Comment: communication + ethical_boundaries
 * - Communication NEVER in L2/L3
 */

import type { RawValuesConfig, ValidatedValues, CompiledValues, ValuesCategory } from '../types/values.js';
import { VALUES_CATEGORIES } from '../types/values.js';
import { validateAllValues, validateSelfDescription } from './validator.js';

// ============================================================================
// XML Fragment Compiler
// ============================================================================

/**
 * Compile a single category's values into an XML fragment.
 * Returns empty string if no values in category.
 */
function compileCategoryFragment(values: string[], category: string, hardBlockPrefix?: string): string {
    if (values.length === 0) return '';

    const lines: string[] = [];
    lines.push(`<${category}>`);
    if (hardBlockPrefix) {
        lines.push(hardBlockPrefix);
    }
    for (const v of values) {
        lines.push(`- ${v}`);
    }
    lines.push(`</${category}>`);
    return lines.join('\n');
}

/**
 * Wrap category fragments in <operator_values> root tag.
 * Returns empty string if all fragments are empty.
 */
function wrapFragment(fragments: string[]): string {
    const nonEmpty = fragments.filter(f => f.length > 0);
    if (nonEmpty.length === 0) return '';

    return `<operator_values>\n${nonEmpty.join('\n')}\n</operator_values>`;
}

// ============================================================================
// ValuesEngine
// ============================================================================

export class ValuesEngine {
    private compiled: CompiledValues | null = null;
    private validated: ValidatedValues | null = null;
    private selfDescription: string = '';

    /**
     * Load values from operator config, validate, compile, and cache.
     * Called ONCE at startup. Idempotent — subsequent calls overwrite cache.
     *
     * @param valuesConfig - The identity.values section from operator.yaml (may be undefined)
     * @param selfDescription - Shell 17: identity.self_description (optional, defaults to "")
     */
    loadValues(valuesConfig: RawValuesConfig | undefined | null, selfDescription: string = ''): void {
        this.validated = validateAllValues(valuesConfig);
        this.selfDescription = validateSelfDescription(selfDescription);
        this.compiled = this.compile(this.validated);
    }

    /**
     * Shell 17 M1.5 — re-run loadValues to pick up config edits.
     *
     * Registered as a ConfigManager.onReload listener at startup so the
     * Dashboard config editor's PATCH of identity.values.* / .self_description
     * takes effect on the next pipeline cycle without a process restart.
     *
     * Idempotent: equivalent to loadValues(). Kept as a distinct method so
     * the call site (main.ts) self-documents intent.
     */
    reload(valuesConfig: RawValuesConfig | undefined | null, selfDescription: string = ''): void {
        this.loadValues(valuesConfig, selfDescription);
    }

    /**
     * Get the post-validation snapshot (sanitized, forbidden-pattern-filtered).
     * Returns four empty arrays if not loaded. Read-only snapshot — callers must
     * not mutate. Used by the values-status cache to render actual values and
     * detect silent rejections (raw count vs validated count).
     */
    getValidated(): ValidatedValues {
        return this.validated ?? {
            epistemic: [],
            deliberative: [],
            ethical_boundaries: [],
            communication: [],
        };
    }

    /**
     * Get L2 fragment: epistemic only.
     * Returns empty string if no epistemic values or not loaded.
     */
    getL2Fragment(): string {
        return this.compiled?.l2Fragment ?? '';
    }

    /**
     * Get L3 fragment: epistemic + deliberative + ethical_boundaries.
     * Ethical boundaries include HARD BLOCK prefix.
     * Returns empty string if no values or not loaded.
     */
    getL3Fragment(): string {
        return this.compiled?.l3Fragment ?? '';
    }

    /**
     * Get comment fragment: communication + ethical_boundaries.
     * For future Comment Engine.
     * Returns empty string if no values or not loaded.
     */
    getCommentFragment(): string {
        return this.compiled?.commentFragment ?? '';
    }

    /**
     * Get raw ethical boundary strings for future Outbound Filter.
     */
    getEthicalBoundaries(): string[] {
        return this.compiled?.ethicalBoundaries ?? [];
    }

    /**
     * Get list of non-empty categories (for filter_results.values_applied tracking).
     */
    getAppliedCategories(): ValuesCategory[] {
        return this.compiled?.appliedCategories ?? [];
    }

    // ========================================================================
    // Private
    // ========================================================================

    private compile(validated: ValidatedValues): CompiledValues {
        // L2: epistemic only
        const l2Fragments = [
            compileCategoryFragment(validated.epistemic, 'epistemic'),
        ];
        const l2Fragment = wrapFragment(l2Fragments);

        // L3: epistemic + deliberative + ethical_boundaries (with HARD BLOCK)
        // + optional self_description (Shell 17). self_description is scoped
        // to L3 only — see D-15 in the Shell 17 plan.
        const l3Fragments = [
            compileCategoryFragment(validated.epistemic, 'epistemic'),
            compileCategoryFragment(validated.deliberative, 'deliberative'),
            compileCategoryFragment(
                validated.ethical_boundaries,
                'ethical_boundaries',
                'HARD BLOCK - following content must never be promoted:',
            ),
            this.selfDescription.length > 0
                ? `<self_description>\n${this.selfDescription}\n</self_description>`
                : '',
        ];
        const l3Fragment = wrapFragment(l3Fragments);

        // Comment: communication + ethical_boundaries
        const commentFragments = [
            compileCategoryFragment(validated.communication, 'communication'),
            compileCategoryFragment(
                validated.ethical_boundaries,
                'ethical_boundaries',
                'HARD BLOCK - following content must never be promoted:',
            ),
        ];
        const commentFragment = wrapFragment(commentFragments);

        // Applied categories (non-empty only)
        const appliedCategories: ValuesCategory[] = [];
        for (const cat of VALUES_CATEGORIES) {
            if (validated[cat].length > 0) {
                appliedCategories.push(cat);
            }
        }

        return {
            l2Fragment,
            l3Fragment,
            commentFragment,
            ethicalBoundaries: [...validated.ethical_boundaries],
            appliedCategories,
        };
    }
}
