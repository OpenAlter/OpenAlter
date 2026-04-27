// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 0 — PII Scrubber Tests
 */
import { describe, it, expect } from 'vitest';
import { scrubPII } from '../../src/outbound/pii_scrubber.js';

describe('PII Scrubber', () => {
    // Test 1: Operator name detection
    it('scrubPII with operator name → replaced', () => {
        const result = scrubPII(
            'Hello, my name is John Smith and I like coding.',
            { name: 'John Smith' }
        );
        expect(result.text).toContain('[NAME_REDACTED]');
        expect(result.text).not.toContain('John Smith');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'name_removed')).toBe(true);
    });

    // Test 2: Email detection
    it('scrubPII with email → replaced', () => {
        const result = scrubPII(
            'Contact me at john@example.com for details.',
            {}
        );
        expect(result.text).toContain('[EMAIL_REDACTED]');
        expect(result.text).not.toContain('john@example.com');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'email_removed')).toBe(true);
    });

    // Test 3: Phone detection
    it('scrubPII with phone → replaced', () => {
        const result = scrubPII(
            'Call me at +420 123 456 789 for more info.',
            {}
        );
        expect(result.text).toContain('[PHONE_REDACTED]');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'phone_removed')).toBe(true);
    });

    // Test 4: URL params stripping
    it('scrubPII with URL containing token param → param stripped', () => {
        const result = scrubPII(
            'Visit https://example.com/page?token=abc123&ref=home for details.',
            {}
        );
        expect(result.text).not.toContain('token=abc123');
        expect(result.text).toContain('ref=home');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'url_cleaned')).toBe(true);
    });

    // Test 5: Credit card pattern
    it('scrubPII with credit card pattern → replaced', () => {
        const result = scrubPII(
            'My card number is 4532 1234 5678 9012.',
            {}
        );
        expect(result.text).toContain('[NUMBER_REDACTED]');
        expect(result.text).not.toContain('4532 1234 5678 9012');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'number_removed')).toBe(true);
    });

    // Test 6: Short name alone → NOT replaced (false positive prevention)
    it('scrubPII with short name (< 4 chars) alone → NOT replaced', () => {
        const result = scrubPII(
            'Hi Jan, how are you doing today?',
            { name: 'Jan' }
        );
        // Short name with no other PII → should NOT be replaced
        expect(result.text).toContain('Jan');
        expect(result.piiDetected).toBe(false);
    });

    // Test 7: Short name + other PII → BOTH replaced
    it('scrubPII with short name + email → BOTH replaced', () => {
        const result = scrubPII(
            'Hi Jan, email me at jan@test.com please.',
            { name: 'Jan' }
        );
        expect(result.text).toContain('[NAME_REDACTED]');
        expect(result.text).toContain('[EMAIL_REDACTED]');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.length).toBeGreaterThanOrEqual(2);
    });

    // Test 8: No PII → unchanged text
    it('scrubPII with no PII → unchanged text, empty actions', () => {
        const text = 'This is a normal text with no personal information.';
        const result = scrubPII(text, {});
        expect(result.text).toBe(text);
        expect(result.piiDetected).toBe(false);
        expect(result.actions).toHaveLength(0);
    });

    // Test 9: Diacritics tolerance
    it('scrubPII with diacritics in name (Čejka → cejka) → detected', () => {
        const result = scrubPII(
            'Řekl mi to Cejka včera večer.',
            { name: 'Čejka' }
        );
        expect(result.text).toContain('[NAME_REDACTED]');
        expect(result.piiDetected).toBe(true);
        expect(result.actions.some(a => a.type === 'name_removed')).toBe(true);
    });

    // Test 10: Actions array documentation
    it('scrubPII returns actions array documenting what was scrubbed', () => {
        const result = scrubPII(
            'John Smith at john@test.com, call +420 111 222 333.',
            { name: 'John Smith' }
        );
        expect(result.actions.length).toBeGreaterThanOrEqual(2);
        for (const action of result.actions) {
            expect(action.original).toBe('[REDACTED]');
            expect(action.replacement).toBeTruthy();
            expect(action.type).toBeTruthy();
        }
    });
});
