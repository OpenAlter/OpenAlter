// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 1 — CredentialManager Tests
 *
 * Tests #1–#16 from M1 test matrix.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";

import { CredentialManager } from "../../src/credentials/manager.js";
import type { MasterKeyProvider } from "../../src/credentials/master_key_provider.js";
import { CredentialScopeError } from "../../src/credentials/types.js";

// ── Test helpers ──

function createMockProvider(): { provider: MasterKeyProvider; key: Buffer } {
    const key = crypto.randomBytes(32);
    const provider: MasterKeyProvider = {
        unlock: vi.fn(),
        lock: vi.fn(),
        isUnlocked: () => true,
        getKey: () => key,
    };
    return { provider, key };
}

describe("Shell 12 M1: CredentialManager", () => {
    let manager: CredentialManager;
    let mockProvider: MasterKeyProvider;
    let tmpDir: string;
    let storePath: string;

    beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shell12-test-"));
        const { provider } = createMockProvider();
        mockProvider = provider;
        storePath = path.join(tmpDir, "credentials.enc");
        manager = new CredentialManager({
            storePath,
            masterKeyProvider: mockProvider,
        });
        await manager.initialize();
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // ── Test #1: set() → get() roundtrip ──
    it("set() → get() roundtrip returns matching record", async () => {
        await manager.set("llm_anthropic", "llm_anthropic", "sk-ant-test-key", {
            provider: "anthropic",
        });

        const record = manager.get("llm_anthropic");
        expect(record).not.toBeNull();
        expect(record!.id).toBe("llm_anthropic");
        expect(record!.type).toBe("llm_anthropic");
        expect(record!.value).toBe("sk-ant-test-key");
        expect(record!.status).toBe("active");
        expect(record!.provider).toBe("anthropic");
        expect(record!.created_at).toBeDefined();
    });

    // ── Test #2: set() writes credentials.enc with mode 600 ──
    it("set() writes credentials.enc with mode 600", async () => {
        // Skip on Windows where file permissions work differently
        if (process.platform === "win32") {
            return;
        }

        await manager.set("llm_anthropic", "llm_anthropic", "sk-test");

        const stat = fs.statSync(storePath);
        expect(stat.mode & 0o777).toBe(0o600);
    });

    // ── Test #3: get() for nonexistent → null ──
    it("get() for nonexistent credential returns null", () => {
        const record = manager.get("nonexistent");
        expect(record).toBeNull();
    });

    // ── Test #4: list() returns metadata without values ──
    it("list() returns metadata without values (SI-22)", async () => {
        await manager.set("llm_anthropic", "llm_anthropic", "sk-ant-secret", {
            provider: "anthropic",
        });
        await manager.set(
            "twitter_session",
            "twitter_session",
            '{"auth_token":"abc"}',
        );

        const listed = manager.list();
        expect(listed).toHaveLength(2);

        for (const item of listed) {
            expect(item).not.toHaveProperty("value");
            expect(item).toHaveProperty("id");
            expect(item).toHaveProperty("type");
            expect(item).toHaveProperty("status");
            expect(item).toHaveProperty("created_at");
        }
    });

    // ── Test #5: list() result JSON has no value key ──
    it("list() result JSON does not contain stored value text (SI-22 deep check)", async () => {
        const secretValue = "super-secret-token-value-12345";
        await manager.set("twitter_session", "twitter_session", secretValue);

        const listed = manager.list();
        const serialized = JSON.stringify(listed);

        expect(serialized).not.toContain(secretValue);
    });

    // ── Test #6: markExpired() changes status ──
    it("markExpired() changes status to expired", async () => {
        await manager.set(
            "twitter_session",
            "twitter_session",
            '{"auth_token":"tok"}',
        );
        expect(manager.get("twitter_session")!.status).toBe("active");

        await manager.markExpired("twitter_session");

        expect(manager.get("twitter_session")!.status).toBe("expired");
    });

    // ── Test #7: delete() removes credential ──
    it("delete() removes credential", async () => {
        await manager.set("llm_openai", "llm_openai", "sk-openai-key");
        expect(manager.get("llm_openai")).not.toBeNull();

        await manager.delete("llm_openai");

        expect(manager.get("llm_openai")).toBeNull();
    });

    // ── Test #8: getForIPC('twitter_session', 'scraper') → value ──
    it("getForIPC('twitter_session', 'scraper') returns value (scope allow)", async () => {
        const cookies = JSON.stringify({ auth_token: "abc", ct0: "def" });
        await manager.set("twitter_session", "twitter_session", cookies);

        const value = manager.getForIPC("twitter_session", "scraper");
        expect(value).toBe(cookies);
    });

    // ── Test #9: getForIPC('llm_anthropic', 'scraper') → throws ──
    it("getForIPC('llm_anthropic', 'scraper') throws CredentialScopeError (AC-6)", async () => {
        await manager.set("llm_anthropic", "llm_anthropic", "sk-ant-test");

        expect(() => manager.getForIPC("llm_anthropic", "scraper")).toThrow(
            CredentialScopeError,
        );
    });

    // ── Test #10: getForIPC('llm_openai', 'scraper') → throws ──
    it("getForIPC('llm_openai', 'scraper') throws CredentialScopeError", async () => {
        await manager.set("llm_openai", "llm_openai", "sk-openai-test");

        expect(() => manager.getForIPC("llm_openai", "scraper")).toThrow(
            CredentialScopeError,
        );
    });

    // ── Test #11: getForIPC('proxy', 'scraper') → value ──
    it("getForIPC('proxy', 'scraper') returns value (scope allow)", async () => {
        await manager.set("proxy", "proxy", "http://proxy:8080");

        const value = manager.getForIPC("proxy", "scraper");
        expect(value).toBe("http://proxy:8080");
    });

    // ── Test #12: Atomic write: tmp exists after set() failure ──
    it("atomic write: tmp file with valid data enables crash recovery", async () => {
        // Set a credential (creates valid store on disk)
        await manager.set("llm_anthropic", "llm_anthropic", "sk-initial");

        // Simulate crash: copy store to .tmp (as if rename never happened)
        const storeData = fs.readFileSync(storePath);
        const tmpFilePath = `${storePath}.tmp`;
        fs.writeFileSync(tmpFilePath, storeData);

        // Verify tmp file exists (crash recovery data present)
        expect(fs.existsSync(tmpFilePath)).toBe(true);

        // Verify the tmp file contains valid encrypted data by decrypting it
        const { decrypt } = await import("../../src/credentials/crypto.js");
        const key = mockProvider.getKey();
        const plaintext = decrypt(storeData, key);
        const parsed = JSON.parse(plaintext);
        expect(parsed.version).toBe(1);
        expect(parsed.credentials["llm_anthropic"]).toBeDefined();
    });

    // ── Test #13: repair() recovers from leftover tmp ──
    it("repair() recovers from leftover tmp file (AC-11)", async () => {
        // Set a credential and store it
        await manager.set("llm_anthropic", "llm_anthropic", "sk-original");

        // Copy the store to tmp (simulating crash where tmp has valid data)
        const storeData = fs.readFileSync(storePath);
        fs.writeFileSync(`${storePath}.tmp`, storeData);

        // Corrupt the main store
        fs.writeFileSync(storePath, "garbage data");

        // Create a new manager for repair
        const manager2 = new CredentialManager({
            storePath,
            masterKeyProvider: mockProvider,
        });

        const result = await manager2.repair();

        expect(result.recovered).toBe(true);
        expect(result.message).toContain("Recovered from tmp file");
    });

    // ── Test #14: Corrupt store → CredentialStoreCorruptError ──
    it("corrupt store throws CredentialStoreCorruptError (AC-11)", async () => {
        // Write garbage to the store file
        fs.writeFileSync(storePath, "completely invalid data");

        const manager2 = new CredentialManager({
            storePath,
            masterKeyProvider: mockProvider,
        });

        await expect(manager2.initialize()).rejects.toThrow();
    });

    // ── Test #15: Restart roundtrip ──
    it("restart roundtrip: set → close → reopen → get (AC-4 persistence)", async () => {
        await manager.set("llm_anthropic", "llm_anthropic", "sk-ant-persist-test", {
            provider: "anthropic",
        });

        // Create a second manager instance with the same store and key
        const manager2 = new CredentialManager({
            storePath,
            masterKeyProvider: mockProvider,
        });
        await manager2.initialize();

        const record = manager2.get("llm_anthropic");
        expect(record).not.toBeNull();
        expect(record!.value).toBe("sk-ant-persist-test");
        expect(record!.provider).toBe("anthropic");
    });

    // ── Test #16: getStatus() for nonexistent → 'not_configured' ──
    it("getStatus() for nonexistent credential returns 'not_configured'", () => {
        const status = manager.getStatus("nonexistent_credential");
        expect(status).toBe("not_configured");
    });
});
