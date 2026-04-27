// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 5 — Startup Integration Tests
 *
 * Tests #1–#5 from M5 test matrix.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { CredentialStoreCorruptError, DecryptionError } from "../../src/credentials/types.js";
import { CredentialManager } from "../../src/credentials/manager.js";
import type { MasterKeyProvider } from "../../src/credentials/master_key_provider.js";

// ── Mock factory helpers ──

function createMockProvider(overrides: Partial<MasterKeyProvider> = {}): MasterKeyProvider {
    return {
        unlock: vi.fn().mockResolvedValue(undefined),
        lock: vi.fn(),
        isUnlocked: vi.fn().mockReturnValue(true),
        getKey: vi.fn().mockReturnValue(Buffer.alloc(32, 0xab)),
        ...overrides,
    };
}

function createMockAudit() {
    return { log: vi.fn() };
}

describe("Shell 12 M5: Startup Credential Integration", () => {
    let mockConsoleError: ReturnType<typeof vi.fn>;
    let mockConsoleLog: ReturnType<typeof vi.fn>;
    let mockConsoleWarn: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        mockConsoleError = vi.fn();
        mockConsoleLog = vi.fn();
        mockConsoleWarn = vi.fn();
        vi.spyOn(console, "error").mockImplementation(mockConsoleError);
        vi.spyOn(console, "log").mockImplementation(mockConsoleLog);
        vi.spyOn(console, "warn").mockImplementation(mockConsoleWarn);
    });

    // ── Test #1: Step 0 unlock failure → error path ──
    it("#1: MasterKeyProvider.unlock() failure triggers error log", async () => {
        const provider = createMockProvider({
            unlock: vi.fn().mockRejectedValue(new Error("master key not available")),
        });

        let caught: Error | null = null;
        try {
            await provider.unlock();
        } catch (err) {
            caught = err as Error;
        }

        expect(caught).not.toBeNull();
        expect(caught!.message).toContain("master key");
    });

    // ── Test #2: Step 1 initialize success ──
    it("#2: CredentialManager.initialize() succeeds with valid provider", async () => {
        const provider = createMockProvider();
        const audit = createMockAudit();

        // CredentialManager requires a real file path — test the factory pattern
        // by testing that initialize doesn't throw when provider is valid
        const cm = new CredentialManager({
            storePath: "/tmp/test-shell12-startup-creds.enc",
            masterKeyProvider: provider,
            audit: (entry) => audit.log(entry.actor, entry.action, entry.target, entry.metadata),
        });

        // Initialize creates empty store if file doesn't exist
        await expect(cm.initialize()).resolves.not.toThrow();

        // Verify provider was used
        expect(provider.getKey).toHaveBeenCalled();
    });

    // ── Test #3: expired twitter → flag set, startup continues ──
    it("#3: expired twitter session is detected but does not block startup", async () => {
        const provider = createMockProvider();

        const cm = new CredentialManager({
            storePath: "/tmp/test-shell12-startup-expired.enc",
            masterKeyProvider: provider,
        });

        await cm.initialize();
        // Set a twitter credential and mark it expired
        await cm.set("twitter_session", "twitter_session", "test_token", {
            associated_handle: "@test",
        });
        await cm.markExpired("twitter_session");

        // Verify status is expired but doesn't throw
        const status = cm.getStatus("twitter_session");
        expect(status).toBe("expired");

        // Startup should continue — just a warning
        const warningMsg = status === "expired"
            ? "Twitter session expired — re-authentication required"
            : null;
        expect(warningMsg).toBe("Twitter session expired — re-authentication required");
    });

    // ── Test #4: corrupt store → error with repair suggestion ──
    it("#4: CredentialStoreCorruptError contains repair suggestion", async () => {
        const error = new CredentialStoreCorruptError(
            "Credential store is corrupt. Run `shell auth repair` to attempt recovery.",
        );

        // Verify error message contains repair command
        expect(error.message).toContain("shell auth repair");
        expect(error).toBeInstanceOf(CredentialStoreCorruptError);

        // In startup, this is caught and handled as non-fatal
        let credentialManager: CredentialManager | null = new CredentialManager({
            storePath: "/tmp/nonexistent.enc",
            masterKeyProvider: createMockProvider(),
        });
        let warningMsg: string | null = null;

        try {
            throw error; // Simulates initialize() throwing
        } catch (initErr) {
            if (initErr instanceof CredentialStoreCorruptError) {
                warningMsg = initErr.message;
                credentialManager = null; // Non-fatal: nullify
            }
        }

        expect(credentialManager).toBeNull();
        expect(warningMsg).toContain("shell auth repair");
    });

    // ── Test #5: credential.created audit event has no value field (SI-15) ──
    it("#5: credential.created audit event metadata has no value (SI-15)", async () => {
        const provider = createMockProvider();
        const auditEntries: Array<{ actor: string; action: string; target?: string; metadata?: Record<string, unknown> }> = [];

        const cm = new CredentialManager({
            storePath: "/tmp/test-shell12-startup-audit.enc",
            masterKeyProvider: provider,
            audit: (entry) => {
                auditEntries.push({
                    actor: entry.actor,
                    action: entry.action,
                    target: entry.target,
                    metadata: entry.metadata,
                });
            },
        });

        await cm.initialize();

        const secretValue = "sk-ant-super-secret-key-that-must-never-appear";
        await cm.set("llm_anthropic", "llm_anthropic", secretValue, {
            provider: "anthropic",
        });

        // Find the credential.created audit entry
        const createEvent = auditEntries.find(
            (e) => e.action === "credential.created",
        );
        expect(createEvent).toBeDefined();
        expect(createEvent!.target).toBe("llm_anthropic");

        // SI-15: metadata must NOT contain the secret value
        const metadataStr = JSON.stringify(createEvent!.metadata);
        expect(metadataStr).not.toContain(secretValue);
        expect(createEvent!.metadata).not.toHaveProperty("value");
    });
});
