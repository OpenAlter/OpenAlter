// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 3 — Twitter Validator Tests
 *
 * Tests #1–#4 from M3 test matrix.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

import { validateTwitterSession } from "../../src/credentials/twitter_validator.js";
import type { CredentialManager } from "../../src/credentials/manager.js";

// ── Mock CredentialManager ──

function createMockManager(
    overrides: Partial<CredentialManager> = {},
): CredentialManager {
    return {
        initialize: vi.fn(),
        get: vi.fn(),
        getForIPC: vi.fn(),
        set: vi.fn(),
        markExpired: vi.fn(),
        delete: vi.fn(),
        list: vi.fn(),
        getStatus: vi.fn(),
        repair: vi.fn(),
        ...overrides,
    } as unknown as CredentialManager;
}

describe("Shell 12 M3: Twitter Session Validator", () => {
    let mockFetch: ReturnType<typeof vi.fn> & typeof fetch;
    let mockManager: CredentialManager;

    beforeEach(() => {
        mockFetch = vi.fn() as any;
        mockManager = createMockManager();
    });

    // ── Test #1: valid session → { valid: true, handle } ──
    it("valid session returns { valid: true, handle }", async () => {
        vi.mocked(mockManager.get).mockReturnValue({
            id: "twitter_session",
            type: "twitter_session",
            value: JSON.stringify({ auth_token: "abc", ct0: "xyz" }),
            status: "active",
            created_at: new Date().toISOString(),
        });

        mockFetch.mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ screen_name: "testuser" }),
        });

        const result = await validateTwitterSession(mockManager, {
            fetchFn: mockFetch,
        });

        expect(result.valid).toBe(true);
        expect(result.handle).toBe("@testuser");
    });

    // ── Test #2: expired session (HTTP 401) → { valid: false } ──
    it("expired session (HTTP 401) returns { valid: false }", async () => {
        vi.mocked(mockManager.get).mockReturnValue({
            id: "twitter_session",
            type: "twitter_session",
            value: JSON.stringify({ auth_token: "abc", ct0: "xyz" }),
            status: "active",
            created_at: new Date().toISOString(),
        });

        mockFetch.mockResolvedValue({
            ok: false,
            status: 401,
        });

        const result = await validateTwitterSession(mockManager, {
            fetchFn: mockFetch,
        });

        expect(result.valid).toBe(false);
        expect(result.reason).toBe("expired");
    });

    // ── Test #3: not_configured (get returns null) ──
    it("not_configured when credential not stored", async () => {
        vi.mocked(mockManager.get).mockReturnValue(null);

        const result = await validateTwitterSession(mockManager, {
            fetchFn: mockFetch,
        });

        expect(result.valid).toBe(false);
        expect(result.reason).toBe("not_configured");
        // fetchFn should NOT have been called
        expect(mockFetch).not.toHaveBeenCalled();
    });

    // ── Test #4: network error → { valid: false, reason containing 'network_error' } ──
    it("network error returns { valid: false, reason: network_error }", async () => {
        vi.mocked(mockManager.get).mockReturnValue({
            id: "twitter_session",
            type: "twitter_session",
            value: JSON.stringify({ auth_token: "abc", ct0: "xyz" }),
            status: "active",
            created_at: new Date().toISOString(),
        });

        mockFetch.mockRejectedValue(new Error("ECONNREFUSED"));

        const result = await validateTwitterSession(mockManager, {
            fetchFn: mockFetch,
        });

        expect(result.valid).toBe(false);
        expect(result.reason).toContain("network_error");
        expect(result.reason).toContain("ECONNREFUSED");
    });
});
