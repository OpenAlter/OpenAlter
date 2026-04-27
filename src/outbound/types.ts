// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 — Outbound Filter Types
 * @module outbound/types
 *
 * All types for the standalone Outbound Filter:
 * PII scrubber, boundary checker, metadata stripper, filter orchestrator.
 */

// ============================================================================
// PII Scrubber
// ============================================================================

/** Record of a single PII scrub action */
export interface PIIAction {
    type: 'name_removed' | 'email_removed' | 'phone_removed' | 'url_cleaned' | 'number_removed' | 'address_flagged';
    original: '[REDACTED]';  // Never store actual PII in action log
    replacement: string;
}

/** Result from scrubPII() */
export interface ScrubResult {
    text: string;           // Scrubbed text
    actions: PIIAction[];   // What was scrubbed
    piiDetected: boolean;   // Any PII found?
}

/** Operator identity for PII matching */
export interface OperatorIdentity {
    name?: string;
    email?: string;
}

// ============================================================================
// Boundary Checker
// ============================================================================

/** Result from checkBoundaries() / checkKeywords() */
export interface BoundaryCheckResult {
    result: 'pass' | 'block' | 'warn';
    violated_boundary: string | null;
    confidence: number;
    suggestion: string | null;
}

// ============================================================================
// Metadata Stripper
// ============================================================================

/** Result from stripMetadata() */
export interface MetadataStripResult {
    actions: string[];       // What was logged/stripped
    timing_logged: boolean;
}

// ============================================================================
// Filter Orchestrator
// ============================================================================

/** Full result from runOutboundFilter() */
export interface OutboundFilterResult {
    passed: boolean;
    scrubbed_text: string;
    pii: ScrubResult;
    metadata: MetadataStripResult;
    boundary: BoundaryCheckResult;
    action: 'pass' | 'block' | 'warn';
}

// ============================================================================
// Outbound Audit
// ============================================================================

/** Row for outbound_audit table insert */
export interface OutboundAuditEntry {
    action_type: 'check' | 'scrub' | 'block' | 'warn' | 'pass';
    original_content: string;
    filtered_content: string | null;
    pii_scrubbed: string | null;       // JSON array of scrubbed PII types
    metadata_stripped: string | null;    // JSON array of stripped metadata
    boundary_check_result: 'pass' | 'block' | 'warn';
    boundary_check_detail: string | null; // JSON detail
}
