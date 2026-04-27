// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 0 — Values Engine Types
 * @module types/values
 *
 * Type definitions for the Values Engine: operator values and principles
 * injected into the LLM pipeline.
 */

/** All supported value categories */
export type ValuesCategory = 'epistemic' | 'deliberative' | 'ethical_boundaries' | 'communication';

/** All value categories as a const array for iteration */
export const VALUES_CATEGORIES: readonly ValuesCategory[] = [
    'epistemic',
    'deliberative',
    'ethical_boundaries',
    'communication',
] as const;

/** Raw values config as parsed from operator.yaml */
export interface RawValuesConfig {
    epistemic: string[];
    deliberative: string[];
    ethical_boundaries: string[];
    communication: string[];
}

/** Values after security validation (sanitized, filtered) */
export interface ValidatedValues {
    epistemic: string[];
    deliberative: string[];
    ethical_boundaries: string[];
    communication: string[];
}

/** Pre-compiled XML fragments cached in memory */
export interface CompiledValues {
    /** L2 fragment: epistemic only */
    l2Fragment: string;
    /** L3 fragment: epistemic + deliberative + ethical_boundaries */
    l3Fragment: string;
    /** Comment fragment: communication + ethical_boundaries */
    commentFragment: string;
    /** Raw ethical boundaries for Outbound Filter */
    ethicalBoundaries: string[];
    /** Non-empty categories for tracking */
    appliedCategories: ValuesCategory[];
}
