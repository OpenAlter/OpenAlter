// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 1 — Values Engine Barrel Export
 * @module values
 */

export { ValuesEngine } from './engine.js';
export {
    validateValue,
    validateAllValues,
    FORBIDDEN_PATTERNS,
    FORBIDDEN_CHARS,
    MAX_VALUE_LENGTH,
    MAX_VALUES_PER_CATEGORY,
} from './validator.js';
