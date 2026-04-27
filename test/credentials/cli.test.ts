// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 5 — CLI Auth Command Tests
 *
 * Tests #6–#7 from M5 test matrix.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleAuthCommand, runAuthStatus } from "../../src/credentials/cli_auth.js";

// Mock the credential modules
vi.mock("../../src/credentials/master_key_provider.js", () => ({
    createMasterKeyProvider: vi.fn(() => ({
        unlock: vi.fn().mockResolvedValue(undefined),
        lock: vi.fn(),
        isUnlocked: vi.fn().mockReturnValue(true),
        getKey: vi.fn().mockReturnValue(Buffer.alloc(32, 0xab)),
    })),
}));

vi.mock("../../src/credentials/manager.js", () => {
    const mockList = vi.fn().mockReturnValue([]);

    const MockCredentialManager = vi.fn(function (this: Record<string, unknown>) {
        this.initialize = vi.fn().mockResolvedValue(undefined);
        this.list = mockList;
        this.get = vi.fn();
        this.set = vi.fn();
        this.delete = vi.fn();
        this.getStatus = vi.fn().mockReturnValue("not_configured");
        this.markExpired = vi.fn();
        this.repair = vi.fn().mockResolvedValue({ recovered: false, message: "Store OK" });
        this.getForIPC = vi.fn();
    });

    return {
        CredentialManager: MockCredentialManager,
        __mockList: mockList,
    };
});

describe("Shell 12 M5: CLI Auth Commands", () => {
    let mockList: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        const mgr = await import("../../src/credentials/manager.js");
        mockList = (mgr as unknown as { __mockList: ReturnType<typeof vi.fn> }).__mockList;
        mockList.mockReset();
    });

    // ── Test #6: `shell auth status` shows credentials without values ──
    it("#6: auth status shows credentials without values (SI-15)", async () => {
        mockList.mockReturnValue([
            {
                id: "twitter_session",
                type: "twitter_session",
                status: "active",
                associated_handle: "@testuser",
                created_at: "2026-03-30T10:00:00Z",
            },
            {
                id: "llm_anthropic",
                type: "llm_anthropic",
                status: "active",
                provider: "anthropic",
                created_at: "2026-03-30T10:00:00Z",
            },
        ]);

        const result = await handleAuthCommand("status", "./config");

        expect(result.exitCode).toBe(0);

        const outputStr = result.output.join("\n");

        // Should contain credential IDs and status
        expect(outputStr).toContain("twitter_session");
        expect(outputStr).toContain("llm_anthropic");
        expect(outputStr).toContain("active");

        // Should NOT contain any credential values
        // (list() structurally never has value field — this confirms output doesn't add any)
        expect(outputStr).not.toContain("sk-ant");
        expect(outputStr).not.toContain("auth_token");
    });

    // ── Test #7: `shell auth status` with empty store ──
    it("#7: auth status with empty store shows 'No credentials configured'", async () => {
        mockList.mockReturnValue([]);

        const result = await handleAuthCommand("status", "./config");

        expect(result.exitCode).toBe(0);

        const outputStr = result.output.join("\n");
        expect(outputStr).toContain("No credentials configured");
    });
});
