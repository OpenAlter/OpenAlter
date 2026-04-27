// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 2 — Outbound Filter E2E Integration Tests
 *
 * Tests the full flow with real database (in-memory SQLite):
 * PII scrub → boundary check → audit log → correct report.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DatabaseManager } from '../../src/storage/database.js';
import { runOutboundFilter } from '../../src/outbound/filter.js';
import { scrubPII } from '../../src/outbound/pii_scrubber.js';
import { checkBoundaries } from '../../src/outbound/boundary_checker.js';

describe('Outbound Filter E2E', () => {
    let db: DatabaseManager;

    beforeEach(() => {
        db = new DatabaseManager(':memory:');
        db.initialize();
    });

    afterEach(() => {
        db.close();
    });

    // Test 6: Full flow — PII scrub → boundary check → audit → correct report
    it('E2E: PII scrub → boundary check → audit → correct report', async () => {
        const result = await runOutboundFilter(
            'Contact john@test.com about this article on technology.',
            { name: 'John' },
            [],
            null,
            db
        );

        // PII should be scrubbed
        expect(result.pii.piiDetected).toBe(true);
        expect(result.scrubbed_text).toContain('[EMAIL_REDACTED]');

        // No boundaries → pass
        expect(result.boundary.result).toBe('pass');
        expect(result.passed).toBe(true);

        // Audit entry should exist
        const raw = db.getRawDatabase();
        const rows = raw.prepare('SELECT * FROM outbound_audit').all() as Array<Record<string, unknown>>;
        expect(rows.length).toBe(1);
        expect(rows[0].boundary_check_result).toBe('pass');
    });

    // Test 7: No ethical boundaries → skip boundary, pass
    it('E2E: no ethical_boundaries configured → skip boundary, pass', async () => {
        const result = await runOutboundFilter(
            'A perfectly normal post about gardening.',
            {},
            [],  // No ethical boundaries
            null,
            db
        );

        expect(result.passed).toBe(true);
        expect(result.action).toBe('pass');
        expect(result.boundary.result).toBe('pass');
        expect(result.boundary.confidence).toBe(1.0);
    });

    // Test 8: Audit completeness
    it('E2E: filter result logged to outbound_audit with all fields', async () => {
        await runOutboundFilter(
            'Email me at test@mail.com about violence against children.',
            {},
            ['No content about violence against children'],
            null,
            db
        );

        const raw = db.getRawDatabase();
        const rows = raw.prepare('SELECT * FROM outbound_audit').all() as Array<Record<string, unknown>>;
        expect(rows.length).toBe(1);

        const row = rows[0];
        expect(row.action_type).toBeDefined();
        expect(row.original_content).toBeDefined();
        expect(row.filtered_content).toBeDefined();
        expect(row.boundary_check_result).toBe('block');
        expect(row.boundary_check_detail).toBeTruthy();
        expect(row.pii_scrubbed).toBeTruthy();
        expect(row.created_at).toBeDefined();

        // Verify PII types were logged
        const piiTypes = JSON.parse(row.pii_scrubbed as string);
        expect(piiTypes).toContain('email_removed');

        // Verify boundary detail
        const detail = JSON.parse(row.boundary_check_detail as string);
        expect(detail.violated).toBeTruthy();
        expect(detail.confidence).toBeGreaterThan(0);
    });

    // Additional E2E: Combined flow with boundary block
    it('E2E: boundary violation blocks even with clean PII', async () => {
        const result = await runOutboundFilter(
            'This article discusses violence against children in detail.',
            {},
            ['No content about violence against children'],
            null,
            db
        );

        expect(result.passed).toBe(false);
        expect(result.action).toBe('block');
        expect(result.boundary.violated_boundary).toBeTruthy();
    });

    // Additional E2E: Multiple filter runs create multiple audit entries
    it('E2E: multiple filter runs create multiple audit entries', async () => {
        await runOutboundFilter('Text one', {}, [], null, db);
        await runOutboundFilter('Text two', {}, [], null, db);
        await runOutboundFilter('Text three', {}, [], null, db);

        const raw = db.getRawDatabase();
        const count = (raw.prepare('SELECT COUNT(*) as count FROM outbound_audit').get() as { count: number }).count;
        expect(count).toBe(3);
    });
});
