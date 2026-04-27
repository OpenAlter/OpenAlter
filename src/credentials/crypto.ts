// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — Cryptographic Primitives
 *
 * AES-256-GCM encrypt/decrypt and scrypt key derivation.
 * Uses ONLY node:crypto — zero external dependencies.
 *
 * Wire format for encrypt() output: [iv:12B][authTag:16B][ciphertext:NB]
 * Salt is managed by the caller (MasterKeyProvider), NOT embedded in output.
 *
 * @module credentials/crypto
 */

import {
    scryptSync,
    randomBytes,
    createCipheriv,
    createDecipheriv,
} from "node:crypto";

import { DecryptionError } from "./types.js";

// ============================================================
// CONSTANTS
// ============================================================

/** scrypt parameters — N=16384, r=8, p=1 (PoC-adequate security) */
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

/** Derived key length in bytes (256 bits) */
const KEY_LENGTH = 32;

/** AES-256-GCM initialization vector length */
const IV_LENGTH = 12;

/** AES-256-GCM authentication tag length */
const AUTH_TAG_LENGTH = 16;

/** Additional Authenticated Data — binds ciphertext to our application */
const AAD = Buffer.from("shell-credentials-v1");

// ============================================================
// KEY DERIVATION
// ============================================================

/**
 * Derive a 256-bit key from password + salt using scrypt.
 * Node.js built-in — no native addon needed.
 * Returns raw 32-byte Buffer — NEVER convert to string.
 *
 * @param password - Password string (from Keychain or stdin prompt)
 * @param salt - Random salt (should be persisted alongside derived data)
 * @returns 32-byte derived key as Buffer
 */
export function deriveKey(password: string, salt: Buffer): Buffer {
    return scryptSync(password, salt, KEY_LENGTH, SCRYPT_PARAMS) as Buffer;
}

// ============================================================
// ENCRYPT
// ============================================================

/**
 * Encrypt plaintext with AES-256-GCM.
 *
 * `key` is a raw 32-byte Buffer (from deriveKey or MasterKeyProvider.getKey()).
 * Generates a random 12-byte IV per call.
 *
 * Output format: [iv:12B][authTag:16B][ciphertext:NB]
 * Salt is NOT included — managed by caller.
 *
 * @param plaintext - String to encrypt
 * @param key - 32-byte encryption key as Buffer
 * @returns Concatenated iv + authTag + ciphertext
 */
export function encrypt(plaintext: string, key: Buffer): Buffer {
    const iv = randomBytes(IV_LENGTH);

    const cipher = createCipheriv("aes-256-gcm", key, iv, {
        authTagLength: AUTH_TAG_LENGTH,
    });
    cipher.setAAD(AAD);

    const encrypted = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
    ]);

    const authTag = cipher.getAuthTag();

    // [iv:12][tag:16][ciphertext:N]
    return Buffer.concat([iv, authTag, encrypted]);
}

// ============================================================
// DECRYPT
// ============================================================

/**
 * Decrypt buffer produced by encrypt().
 *
 * `key` is a raw 32-byte Buffer.
 * Throws DecryptionError if key is wrong or data has been tampered with.
 *
 * @param encrypted - Buffer in format [iv:12][tag:16][ciphertext:N]
 * @param key - 32-byte decryption key as Buffer
 * @returns Decrypted plaintext string
 * @throws {DecryptionError} On wrong key or tampered data
 */
export function decrypt(encrypted: Buffer, key: Buffer): string {
    if (encrypted.length < IV_LENGTH + AUTH_TAG_LENGTH) {
        throw new DecryptionError(
            `Encrypted data too short: expected at least ${IV_LENGTH + AUTH_TAG_LENGTH} bytes, got ${encrypted.length}`,
        );
    }

    const iv = encrypted.subarray(0, IV_LENGTH);
    const authTag = encrypted.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
    const ciphertext = encrypted.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

    try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv, {
            authTagLength: AUTH_TAG_LENGTH,
        });
        decipher.setAAD(AAD);
        decipher.setAuthTag(authTag);

        const decrypted = Buffer.concat([
            decipher.update(ciphertext),
            decipher.final(),
        ]);

        return decrypted.toString("utf8");
    } catch (err) {
        throw new DecryptionError(
            `Decryption failed: ${(err as Error).message}`,
        );
    }
}
