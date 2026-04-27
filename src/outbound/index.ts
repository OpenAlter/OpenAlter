// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 — Outbound Filter barrel export
 * @module outbound
 */

export { scrubPII } from './pii_scrubber.js';
export { checkKeywords, checkBoundaries } from './boundary_checker.js';
export { stripMetadata } from './metadata_stripper.js';
export { runOutboundFilter } from './filter.js';
export type {
    PIIAction,
    ScrubResult,
    OperatorIdentity,
    BoundaryCheckResult,
    MetadataStripResult,
    OutboundFilterResult,
    OutboundAuditEntry,
} from './types.js';
