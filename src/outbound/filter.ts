// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 1 — Outbound Filter Orchestrator
 * @module outbound/filter
 *
 * Orchestrates the full outbound filter pipeline:
 * 1. PII scrub
 * 2. Metadata strip
 * 3. Boundary check
 * 4. Aggregate results
 * 5. Log to outbound_audit
 */

import type { OutboundFilterResult, OperatorIdentity, OutboundAuditEntry } from './types.js';
import type { OllamaClient } from '../llm/ollama_client.js';
import type { DatabaseManager } from '../storage/database.js';
import { scrubPII } from './pii_scrubber.js';
import { stripMetadata } from './metadata_stripper.js';
import { checkBoundaries } from './boundary_checker.js';

/**
 * Run the full outbound filter pipeline.
 *
 * Flow: PII scrub → metadata strip → boundary check → aggregate → audit log.
 *
 * @param text - Text to check
 * @param operatorIdentity - Operator name/email for PII matching
 * @param ethicalBoundaries - Boundary strings from ValuesEngine
 * @param ollama - OllamaClient for semantic check (null = keyword-only)
 * @param db - DatabaseManager for audit logging (optional — null = no audit)
 */
export async function runOutboundFilter(
    text: string,
    operatorIdentity: OperatorIdentity,
    ethicalBoundaries: string[],
    ollama: OllamaClient | null,
    db?: DatabaseManager | null,
): Promise<OutboundFilterResult> {
    // Step 1: PII Scrub
    const piiResult = scrubPII(text, operatorIdentity);

    // Step 2: Metadata Strip (use current timestamp)
    const metadataResult = stripMetadata({ timestamp: new Date().toISOString() });

    // Step 3: Boundary Check (on scrubbed text)
    const boundaryResult = await checkBoundaries(piiResult.text, ethicalBoundaries, ollama);

    // Step 4: Determine overall action
    let action: 'pass' | 'block' | 'warn' = 'pass';
    if (boundaryResult.result === 'block') {
        action = 'block';
    } else if (boundaryResult.result === 'warn') {
        action = 'warn';
    }

    const result: OutboundFilterResult = {
        passed: action === 'pass',
        scrubbed_text: piiResult.text,
        pii: piiResult,
        metadata: metadataResult,
        boundary: boundaryResult,
        action,
    };

    // Step 5: Log to outbound_audit (if db available)
    if (db) {
        try {
            const auditEntry: OutboundAuditEntry = {
                action_type: action === 'pass' ? (piiResult.piiDetected ? 'scrub' : 'pass') : action,
                original_content: text,
                filtered_content: piiResult.text,
                pii_scrubbed: piiResult.actions.length > 0
                    ? JSON.stringify(piiResult.actions.map(a => a.type))
                    : null,
                metadata_stripped: metadataResult.actions.length > 0
                    ? JSON.stringify(metadataResult.actions)
                    : null,
                boundary_check_result: boundaryResult.result,
                boundary_check_detail: boundaryResult.violated_boundary
                    ? JSON.stringify({
                        violated: boundaryResult.violated_boundary,
                        confidence: boundaryResult.confidence,
                        suggestion: boundaryResult.suggestion,
                    })
                    : null,
            };
            insertOutboundAudit(db, auditEntry);
        } catch {
            // Audit failure should not block the filter result
        }
    }

    return result;
}

/**
 * Insert an outbound audit entry into the database.
 */
export function insertOutboundAudit(db: DatabaseManager, entry: OutboundAuditEntry): void {
    const raw = db.getRawDatabase();
    const stmt = raw.prepare(`
        INSERT INTO outbound_audit
        (action_type, original_content, filtered_content, pii_scrubbed,
         metadata_stripped, boundary_check_result, boundary_check_detail)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
        entry.action_type,
        entry.original_content,
        entry.filtered_content,
        entry.pii_scrubbed,
        entry.metadata_stripped,
        entry.boundary_check_result,
        entry.boundary_check_detail,
    );
}
