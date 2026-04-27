// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 0 — MasterKeyProvider Tests
 *
 * Tests #8–#12 from M0 test matrix.
 * keytar is mocked entirely — no native addon needed for tests.
 */

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

// Mock keytar before importing the module under test
vi.mock("keytar", () => ({
    getPassword: vi.fn(),
    setPassword: vi.fn(),
}));

import { createMasterKeyProvider } from "../../src/credentials/master_key_provider.js";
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
