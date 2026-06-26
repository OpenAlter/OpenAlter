// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — Master Key Provider
 *
 * Platform-agnostic master key management.
 * macOS: Keychain via keytar → derive 32-byte key via scrypt.
 * Linux/other: stdin password prompt → derive 32-byte key via scrypt.
 *
 * getKey() returns raw 32-byte Buffer — NEVER convert to string.
 * lock() calls key.fill(0) for in-place zeroing before releasing reference.
 *
 * SI-24: Master key lives exclusively in Core process memory.
 * No child process, IPC, or log has access.
 *
 * @module credentials/master_key_provider
 */

import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { deriveKey } from "./crypto.js";

// ============================================================
// INTERFACE
// ============================================================

export interface MasterKeyProvider {
    /**
     * Retrieve or prompt for master key.
     * macOS: Keychain prompt → derive 32-byte key via scrypt
     * Linux: stdin password prompt or Secret Service → derive 32-byte key
     * Failure: throws Error (caller should FATAL EXIT)
     */
    unlock(): Promise<void>;

    /** Clear key from memory. Calls key.fill(0) before releasing reference. */
    lock(): void;

    /** Check if key is currently available in memory. */
    isUnlocked(): boolean;

    /**
     * Get the current derived key as raw 32-byte Buffer.
     * Throws if locked.
     * NEVER convert to string — pass directly to encrypt()/decrypt().
     */
    getKey(): Buffer;
}

// ============================================================
// OPTIONS
// ============================================================

export interface MasterKeyProviderOptions {
    /** Keychain service name (default: 'openalter') */
    serviceName?: string;
    /** Keychain account name (default: 'master-key') */
    accountName?: string;
    /** Override stdin prompt (for testing). Returns password string. */
    promptFn?: () => Promise<string>;
}

// ============================================================
// CONSTANTS
// ============================================================

/**
 * Fixed application salt for deriving the 32-byte key from a password.
 * This is NOT a per-encryption salt — it binds the key derivation
 * to our application. Per-encryption randomness comes from the IV.
 */
const APP_SALT = Buffer.from("openalter-master-key-derivation-salt-v1");

/** The insecure placeholder docker-compose historically defaulted to. */
export const PLACEHOLDER_KEY = "changeme";

// ============================================================
// KEY POLICY HELPERS (shared with main startup + setup tooling)
// ============================================================

/**
 * Classify a MASTER_KEY env value. Returns a human-readable problem string if
 * the value is *present but unusable* (empty, whitespace, or the insecure
 * placeholder), or null when it is absent (→ fall back to keychain/prompt) or a
 * real key. Centralizes the "is this a real master key" rule so startup, the
 * provider, and `setup:keys --status` all agree — no silently-accepted default.
 */
export function masterKeyEnvProblem(value: string | undefined): string | null {
    if (value === undefined) return null; // not set → keychain/prompt path is fine
    const v = value.trim();
    if (v === "") return "MASTER_KEY is set but empty.";
    if (v === PLACEHOLDER_KEY) {
        return `MASTER_KEY is the insecure placeholder '${PLACEHOLDER_KEY}'.`;
    }
    return null;
}

/**
 * Short correlation fingerprint (first4…last4) for confirming, without doubt,
 * that the key saved by the operator is the one in use. Reveals only 8 of a
 * 64-char key — negligible, and `setup:keys` already displays the full value.
 */
export function keyFingerprint(secret: string): string {
    const s = secret.trim();
    if (s.length <= 10) return "…";
    return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

// ============================================================
// FACTORY
// ============================================================

/**
 * Create a MasterKeyProvider instance.
 * Auto-detects platform: macOS → try Keychain, else → prompt.
 * Tests inject a mock promptFn to avoid stdin interaction.
 */
export function createMasterKeyProvider(
    options?: MasterKeyProviderOptions,
): MasterKeyProvider {
    const serviceName = options?.serviceName ?? "openalter";
    const accountName = options?.accountName ?? "master-key";
    const promptFn = options?.promptFn ?? defaultPromptFn;

    let derivedKey: Buffer | null = null;

    return {
        async unlock(): Promise<void> {
            if (derivedKey !== null) {
                return; // Already unlocked
            }

            // Priority 1: MASTER_KEY env var (Docker / non-interactive).
            // A *present-but-placeholder* value is a misconfiguration, not a
            // signal to silently fall back — reject it so setup is never
            // half-done with an insecure default. An absent var falls through.
            if ("MASTER_KEY" in process.env) {
                // Normalize ONCE: validation, fingerprint (keyFingerprint),
                // .env reads (readEnvVar), and setup verification all operate on
                // the trimmed value — so derive from the trimmed value too, or a
                // stray space would derive a key that the logged/`setup:status`
                // fingerprint misrepresents (and a later clean restart couldn't
                // decrypt). An *unset* var still falls through to keychain.
                const envKey = (process.env.MASTER_KEY ?? "").trim();
                delete process.env.MASTER_KEY; // Clear from env immediately
                const problem = masterKeyEnvProblem(envKey);
                if (problem) {
                    throw new Error(
                        `${problem} Run \`pnpm run setup:keys\` to set a real key, `
                        + "or unset MASTER_KEY to use the OS keychain.",
                    );
                }
                derivedKey = deriveKey(envKey, APP_SALT);
                return;
            }

            // Priority 2: keytar (macOS Keychain / Linux Secret Service)
            if (process.platform === "darwin" || process.platform === "linux") {
                try {
                    const keytar = await tryImportKeytar();
                    if (keytar) {
                        const stored = await keytar.getPassword(
                            serviceName,
                            accountName,
                        );
                        if (stored !== null) {
                            // Existing password in Keychain → derive key
                            derivedKey = deriveKey(stored, APP_SALT);
                            return;
                        }
                        // First run: no password in Keychain → prompt, then store
                        const password = await promptFn();
                        if (!password) {
                            throw new Error(
                                "Master key password cannot be empty",
                            );
                        }
                        await keytar.setPassword(
                            serviceName,
                            accountName,
                            password,
                        );
                        derivedKey = deriveKey(password, APP_SALT);
                        return;
                    }
                } catch {
                    // keytar unavailable or errored — fall through to prompt
                }
            }

            // Fallback: password prompt → derive key
            const password = await promptFn();
            if (!password) {
                throw new Error("Master key password cannot be empty");
            }
            derivedKey = deriveKey(password, APP_SALT);
        },

        lock(): void {
            if (derivedKey !== null) {
                derivedKey.fill(0); // In-place zeroing of underlying ArrayBuffer
                derivedKey = null;
            }
        },

        isUnlocked(): boolean {
            return derivedKey !== null;
        },

        getKey(): Buffer {
            if (derivedKey === null) {
                throw new Error(
                    "Master key is locked. Call unlock() before getKey().",
                );
            }
            return derivedKey;
        },
    };
}

// ============================================================
// HELPERS
// ============================================================

/** Keytar module interface (subset we use) */
interface KeytarModule {
    getPassword(service: string, account: string): Promise<string | null>;
    setPassword(
        service: string,
        account: string,
        password: string,
    ): Promise<void>;
}

/**
 * Try to dynamically import keytar.
 * Returns null if keytar is not installed or binary is missing.
 */
async function tryImportKeytar(): Promise<KeytarModule | null> {
    try {
        const keytar = (await import("keytar")) as KeytarModule;
        return keytar;
    } catch {
        return null;
    }
}

/**
 * Default stdin prompt for master key password.
 * Used when keytar is unavailable.
 */
async function defaultPromptFn(): Promise<string> {
    return new Promise((resolve) => {
        const rl = createInterface({
            input: process.stdin,
            output: process.stderr,
        });
        process.stderr.write("Enter master key password: ");
        rl.question("", (answer) => {
            rl.close();
            resolve(answer.trim());
        });
    });
}
