// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — MasterKeyProvider Tests
 *
 * Tests #8–#12 from M0 test matrix.
 * keytar is mocked entirely — no native addon needed for tests.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";

// Mock keytar before importing the module under test
vi.mock("keytar", () => ({
    getPassword: vi.fn(),
    setPassword: vi.fn(),
}));

import {
    createMasterKeyProvider,
    masterKeyEnvProblem,
    keyFingerprint,
} from "../../src/credentials/master_key_provider.js";
import type { MasterKeyProvider } from "../../src/credentials/master_key_provider.js";

// Import the mocked keytar to control its behavior in tests
// eslint-disable-next-line @typescript-eslint/no-require-imports
const keytar = await import("keytar");

describe("Shell 12 M0: MasterKeyProvider", () => {
    let mockGetPassword: Mock;
    let mockSetPassword: Mock;

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetPassword = keytar.getPassword as unknown as Mock;
        mockSetPassword = keytar.setPassword as unknown as Mock;
    });

    // ── Test #8 ──
    it("unlock() with existing Keychain password → isUnlocked() is true, getKey() returns Buffer", async () => {
        // Keychain has an existing password
        mockGetPassword.mockResolvedValue("existing-master-password");

        const provider = createMasterKeyProvider({
            promptFn: async () => "should-not-be-called",
        });

        await provider.unlock();

        expect(provider.isUnlocked()).toBe(true);
        expect(provider.getKey()).toBeInstanceOf(Buffer);
        expect(provider.getKey().length).toBe(32);
        expect(mockGetPassword).toHaveBeenCalledWith("openalter", "master-key");
    });

    // ── Test #9 ──
    it("unlock() with prompt fallback when keytar returns null → getKey() returns 32-byte Buffer", async () => {
        // Keychain has no password (first run or keytar unavailable)
        mockGetPassword.mockResolvedValue(null);
        mockSetPassword.mockResolvedValue(undefined);

        const promptFn = vi.fn().mockResolvedValue("prompted-key");

        const provider = createMasterKeyProvider({ promptFn });

        await provider.unlock();

        expect(provider.isUnlocked()).toBe(true);
        const key = provider.getKey();
        expect(key).toBeInstanceOf(Buffer);
        expect(key.length).toBe(32);
        // On first run with keytar available, it should store the password
        // and derive key from it. promptFn is called because getPassword returned null.
        // Since keytar.setPassword is available, the password should be stored.
    });

    // ── Test #10 ──
    it("lock() zeroes key buffer — isUnlocked() false, getKey() throws, original buffer zeroed", async () => {
        mockGetPassword.mockResolvedValue("test-password");

        const provider = createMasterKeyProvider();

        await provider.unlock();
        expect(provider.isUnlocked()).toBe(true);

        // Capture reference to the key buffer BEFORE lock
        const keyBefore = provider.getKey();
        expect(keyBefore).toBeInstanceOf(Buffer);

        // Verify the key has non-zero content before lock
        const hasNonZero = keyBefore.some((byte) => byte !== 0);
        expect(hasNonZero).toBe(true);

        // Lock
        provider.lock();

        expect(provider.isUnlocked()).toBe(false);
        expect(() => provider.getKey()).toThrow();

        // Original buffer should be filled with zeros (in-place zeroing)
        const allZero = keyBefore.every((byte) => byte === 0);
        expect(allZero).toBe(true);
    });

    // ── Test #11 ──
    it("getKey() when locked throws Error (not CredentialScopeError)", () => {
        const provider = createMasterKeyProvider();

        // Never unlocked — should throw
        expect(() => provider.getKey()).toThrow(Error);
        expect(() => provider.getKey()).toThrow(
            "Master key is locked. Call unlock() before getKey().",
        );
    });

    // ── Test #12 ──
    it("unlock() failure when both keytar AND promptFn throw → throws Error", async () => {
        // keytar throws (binary missing)
        mockGetPassword.mockRejectedValue(
            new Error("keytar binary not found"),
        );

        // promptFn also throws
        const promptFn = vi
            .fn()
            .mockRejectedValue(new Error("stdin not available"));

        const provider = createMasterKeyProvider({ promptFn });

        await expect(provider.unlock()).rejects.toThrow();
    });
});

describe("masterKeyEnvProblem", () => {
    it("returns null when unset (→ keychain path)", () => {
        expect(masterKeyEnvProblem(undefined)).toBeNull();
    });
    it("flags an empty value", () => {
        expect(masterKeyEnvProblem("")).toMatch(/empty/i);
        expect(masterKeyEnvProblem("   ")).toMatch(/empty/i);
    });
    it("flags the insecure placeholder", () => {
        expect(masterKeyEnvProblem("changeme")).toMatch(/changeme|placeholder/i);
        expect(masterKeyEnvProblem("  changeme  ")).toMatch(/changeme|placeholder/i);
    });
    it("accepts a real key", () => {
        expect(masterKeyEnvProblem("a".repeat(64))).toBeNull();
    });
});

describe("keyFingerprint", () => {
    it("renders first4…last4", () => {
        expect(keyFingerprint("0123456789abcdef0123456789abcdef")).toBe("0123…cdef");
    });
    it("collapses very short secrets", () => {
        expect(keyFingerprint("abc")).toBe("…");
    });
});

describe("MasterKeyProvider — MASTER_KEY env handling", () => {
    const ORIGINAL = process.env.MASTER_KEY;
    afterEach(() => {
        if (ORIGINAL === undefined) delete process.env.MASTER_KEY;
        else process.env.MASTER_KEY = ORIGINAL;
    });

    it("rejects MASTER_KEY=changeme (no silent insecure default)", async () => {
        process.env.MASTER_KEY = "changeme";
        const provider = createMasterKeyProvider();
        await expect(provider.unlock()).rejects.toThrow(/changeme|placeholder/i);
    });

    it("rejects an empty/whitespace MASTER_KEY", async () => {
        process.env.MASTER_KEY = "   ";
        const provider = createMasterKeyProvider();
        await expect(provider.unlock()).rejects.toThrow(/empty/i);
    });

    it("accepts a real MASTER_KEY and derives a 32-byte key", async () => {
        process.env.MASTER_KEY = "a".repeat(64);
        const provider = createMasterKeyProvider();
        await provider.unlock();
        expect(provider.isUnlocked()).toBe(true);
        expect(provider.getKey().length).toBe(32);
        // The provider clears the env var after consuming it.
        expect(process.env.MASTER_KEY).toBeUndefined();
    });

    it("derives the SAME key whether or not MASTER_KEY has surrounding whitespace", async () => {
        // The derive site normalizes (trims) so the key in use matches the
        // value validated, fingerprinted, and reported by setup:status — a
        // stray space must not silently produce a divergent, undecryptable key.
        const clean = "a".repeat(64);

        process.env.MASTER_KEY = clean;
        const p1 = createMasterKeyProvider();
        await p1.unlock();
        const keyClean = Buffer.from(p1.getKey()); // copy before lock zeroes it

        process.env.MASTER_KEY = `  ${clean}  `;
        const p2 = createMasterKeyProvider();
        await p2.unlock();
        const keyPadded = Buffer.from(p2.getKey());

        expect(keyPadded.equals(keyClean)).toBe(true);
    });
});
