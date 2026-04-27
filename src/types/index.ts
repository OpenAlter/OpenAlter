// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 0 — Types Barrel Export
 * @module types
 */

export type {
    OperatorFeedback,
    FeedbackEmbedding,
    InterestProfile,
    SimilarPost,
    OperatorFeedbackStats,
} from './feedback.js';

export type {
    SourcePriority,
    ListMember,
} from './sources.js';

export type {
    FileEntry,
    DbSchemaEntry,
    IntegrityManifest,
    ExecutionMode,
    IntegritySeverity,
    IntegrityCheckResult,
    IntegrityStatus,
    IntegrityReport,
} from './integrity.js';

export type {
    ValuesCategory,
    RawValuesConfig,
    ValidatedValues,
    CompiledValues,
} from './values.js';

export { VALUES_CATEGORIES } from './values.js';
