// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — Crypto Primitives Tests
 *
 * Tests #1–#7 from M0 test matrix.
 */

import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { deriveKey, encrypt, decrypt } from "../../src/credentials/crypto.js";
import { DecryptionError } from "../../src/credentials/types.js";

/** IV length in encrypt output */
const IV_LENGTH = 12;
/** Auth tag length in encrypt output */
const AUTH_TAG_LENGTH = 16;

describe("Shell 12 M0: crypto primitives", () => {
    // ── Test #1 ──
    it("encrypt → decrypt roundtrip returns original plaintext", () => {
        const key = randomBytes(32);
        const plaintext = "Hello, this is a secret credential value!";

        const encrypted = encrypt(plaintext, key);
        const decrypted = decrypt(encrypted, key);

        expect(decrypted).toBe(plaintext);
    });

    // ── Test #2 ──
    it("decrypt with wrong key throws DecryptionError", () => {
        const key = randomBytes(32);
        const wrongKey = randomBytes(32);
        const plaintext = "secret data";

        const encrypted = encrypt(plaintext, key);

        expect(() => decrypt(encrypted, wrongKey)).toThrow(DecryptionError);
    });

    // ── Test #3 ──
    it("decrypt with tampered ciphertext throws DecryptionError (authTag mismatch)", () => {
        const key = randomBytes(32);
        const plaintext = "tamper-test data";

        const encrypted = encrypt(plaintext, key);

        // Tamper with ciphertext bytes (after iv:12 + tag:16 = offset 28)
        const tampered = Buffer.from(encrypted);
        if (tampered.length > IV_LENGTH + AUTH_TAG_LENGTH) {
            tampered[IV_LENGTH + AUTH_TAG_LENGTH] ^= 0xff;
        }

        expect(() => decrypt(tampered, key)).toThrow(DecryptionError);
    });

    // ── Test #4 ──
    it("deriveKey with same password and salt returns deterministic Buffer output", () => {
        const salt = randomBytes(32);
        const password = "test-password-123";

        const key1 = deriveKey(password, salt);
        const key2 = deriveKey(password, salt);

        expect(key1).toBeInstanceOf(Buffer);
        expect(key2).toBeInstanceOf(Buffer);
        expect(key1.equals(key2)).toBe(true);
    });

    // ── Test #5 ──
    it("deriveKey with different salt returns different Buffer output", () => {
        const salt1 = randomBytes(32);
        const salt2 = randomBytes(32);
        const password = "same-password";

        const key1 = deriveKey(password, salt1);
        const key2 = deriveKey(password, salt2);

        expect(key1).toBeInstanceOf(Buffer);
        expect(key2).toBeInstanceOf(Buffer);
        expect(key1.equals(key2)).toBe(false);
    });

    // ── Test #6 ──
    it("encrypt output format is [iv:12][tag:16][ciphertext:N]", () => {
        const key = randomBytes(32);
        const plaintext = "format-test";

        const encrypted = encrypt(plaintext, key);

        // Minimum size: iv(12) + tag(16) = 28 bytes + ciphertext
        expect(encrypted.length).toBeGreaterThanOrEqual(
            IV_LENGTH + AUTH_TAG_LENGTH,
        );

        // Ciphertext length ≥ plaintext length for AES-GCM (stream cipher — same length)
        const ciphertextLength =
            encrypted.length - IV_LENGTH - AUTH_TAG_LENGTH;
        expect(ciphertextLength).toBe(Buffer.byteLength(plaintext, "utf8"));

        // Total = 12 + 16 + plaintext_byte_length
        expect(encrypted.length).toBe(
            IV_LENGTH +
                AUTH_TAG_LENGTH +
                Buffer.byteLength(plaintext, "utf8"),
        );
    });

    // ── Test #7 ──
    it("encrypt/decrypt roundtrip works with empty string", () => {
        const key = randomBytes(32);
        const plaintext = "";

        const encrypted = encrypt(plaintext, key);
        const decrypted = decrypt(encrypted, key);

        expect(decrypted).toBe(plaintext);
        // Empty plaintext → output is just iv(12) + tag(16) = 28 bytes
        expect(encrypted.length).toBe(IV_LENGTH + AUTH_TAG_LENGTH);
    });
});
