// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 1 — Filter Orchestrator Tests
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runOutboundFilter, insertOutboundAudit } from '../../src/outbound/filter.js';
import { stripMetadata } from '../../src/outbound/metadata_stripper.js';
import { DatabaseManager } from '../../src/storage/database.js';

describe('Metadata Stripper', () => {
    // Test 9: stripMetadata logs timing
    it('stripMetadata logs timing', () => {
        const result = stripMetadata({ timestamp: '2026-03-24T00:00:00Z' });
        expect(result.timing_logged).toBe(true);
        expect(result.actions.length).toBeGreaterThan(0);
        expect(result.actions[0]).toContain('timing_logged');
    });
});

describe('Filter Orchestrator', () => {
    let db: DatabaseManager;

    beforeEach(() => {
        db = new DatabaseManager(':memory:');
        db.initialize();
    });

    afterEach(() => {
        db.close();
    });

    // Test 5: Clean text → pass
    it('runOutboundFilter clean text → pass + no scrubbing', async () => {
        const result = await runOutboundFilter(
            'This is a clean text about technology.',
            {},
            [],
            null,
            db
        );
        expect(result.passed).toBe(true);
        expect(result.action).toBe('pass');
        expect(result.pii.piiDetected).toBe(false);
        expect(result.boundary.result).toBe('pass');
    });

    // Test 6: PII → scrubbed + pass (PII doesn't block)
    it('runOutboundFilter with PII → scrubbed + pass', async () => {
        const result = await runOutboundFilter(
            'Contact john@example.com for details.',
            {},
            [],
            null,
            db
        );
        expect(result.passed).toBe(true);
        expect(result.action).toBe('pass');
        expect(result.pii.piiDetected).toBe(true);
        expect(result.scrubbed_text).toContain('[EMAIL_REDACTED]');
    });

    // Test 7: Boundary violation → block
    it('runOutboundFilter with boundary violation → block', async () => {
        const result = await runOutboundFilter(
            'This promotes violence against children.',
            {},
            ['No content about violence against children'],
            null,
            db
        );
        expect(result.passed).toBe(false);
        expect(result.action).toBe('block');
        expect(result.boundary.result).toBe('block');
    });

    // Test 8: PII + boundary violation → scrub + block
    it('runOutboundFilter with PII + boundary violation → scrub + block', async () => {
        const result = await runOutboundFilter(
            'john@test.com says violence against children is ok.',
            {},
            ['No content about violence against children'],
            null,
            db
        );
        expect(result.passed).toBe(false);
        expect(result.action).toBe('block');
        expect(result.pii.piiDetected).toBe(true);
        expect(result.scrubbed_text).toContain('[EMAIL_REDACTED]');
    });

    // Test 10: Audit entry created
    it('outbound_audit entry created for each filter run', async () => {
        await runOutboundFilter('Test text', {}, [], null, db);

        const raw = db.getRawDatabase();
        const rows = raw.prepare('SELECT * FROM outbound_audit').all() as Array<Record<string, unknown>>;
        expect(rows.length).toBe(1);
        expect(rows[0].action_type).toBe('pass');
        expect(rows[0].boundary_check_result).toBe('pass');
    });

    // Test 12: Filter result contains all three sub-results
    it('filter result contains all three sub-results', async () => {
        const result = await runOutboundFilter('Some text', {}, [], null, db);
        expect(result.pii).toBeDefined();
        expect(result.pii.text).toBeDefined();
        expect(result.pii.actions).toBeDefined();
        expect(result.metadata).toBeDefined();
        expect(result.metadata.timing_logged).toBeDefined();
        expect(result.boundary).toBeDefined();
        expect(result.boundary.result).toBeDefined();
        expect(result.boundary.confidence).toBeDefined();
    });
});
