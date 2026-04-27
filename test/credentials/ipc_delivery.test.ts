// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 2 — IPC Delivery Tests
 *
 * Tests #1–#8 from M2 test matrix.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as path from "node:path";

import {
    IpcScraperMessage,
    IpcCredentialExpiredMessage,
} from "../../src/schemas/ipc_messages.js";
import { IpcManager } from "../../src/core/ipc_manager.js";
import type { IpcCallbacks } from "../../src/core/ipc_manager.js";
import {
    prepareCredentialsForIPC,
    handleCredentialExpired,
} from "../../src/credentials/ipc_delivery.js";
import type { CredentialManager } from "../../src/credentials/manager.js";
import { CredentialScopeError } from "../../src/credentials/types.js";
import type { AuditFunction, AuditEntry } from "../../src/core/audit.js";

// ── Mock CredentialManager factory ──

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

// ════════════════════════════════════════════════════════════════
// IPC Schema Tests (#1–#2)
// ════════════════════════════════════════════════════════════════

describe("Shell 12 M2: IPC schema — credential_expired", () => {
    // ── Test #1 ──
    it("credential_expired message validates successfully", () => {
        const result = IpcCredentialExpiredMessage.safeParse({
            type: "credential_expired",
            credential_id: "twitter_session",
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("credential_expired");
            expect(result.data.credential_id).toBe("twitter_session");
        }
    });

    // ── Test #2 ──
    it("credential_expired with empty id fails validation", () => {
        const result = IpcCredentialExpiredMessage.safeParse({
            type: "credential_expired",
            credential_id: "",
        });
        expect(result.success).toBe(false);
    });
});

// ════════════════════════════════════════════════════════════════
// IPC Delivery Tests (#3–#6, #8)
// ════════════════════════════════════════════════════════════════

describe("Shell 12 M2: ipc_delivery", () => {
    let mockManager: CredentialManager;
    let mockAudit: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        mockAudit = vi.fn();
        mockManager = createMockManager();
    });

    // ── Test #3 ──
    it("prepareCredentialsForIPC with twitter_session returns JSON with value", () => {
        const cookieJson = '{"auth_token":"abc","ct0":"xyz"}';
        vi.mocked(mockManager.getForIPC).mockReturnValueOnce(cookieJson);

        const result = prepareCredentialsForIPC(
            mockManager,
            ["twitter_session"],
            mockAudit,
        );

        const parsed = JSON.parse(result);
        expect(parsed.type).toBe("credentials");
        expect(parsed.twitter_session).toBe(cookieJson);
        expect(mockManager.getForIPC).toHaveBeenCalledWith(
            "twitter_session",
            "scraper",
        );
    });

    // ── Test #4 ──
    it("prepareCredentialsForIPC with llm key — excluded by scope", () => {
        vi.mocked(mockManager.getForIPC).mockImplementation(
            (id: string, _consumer: string) => {
                if (id === "llm_anthropic") {
                    throw new CredentialScopeError(
                        "llm_anthropic",
                        "scraper",
                    );
                }
                return "some-value";
            },
        );

        const result = prepareCredentialsForIPC(
            mockManager,
            ["llm_anthropic"],
            mockAudit,
        );

        const parsed = JSON.parse(result);
        expect(parsed).not.toHaveProperty("llm_anthropic");
        expect(parsed.type).toBe("credentials");
    });

    // ── Test #5 ──
    it("handleCredentialExpired calls markExpired with correct ID", async () => {
        await handleCredentialExpired(
            mockManager,
            "twitter_session",
            mockAudit,
        );

        expect(mockManager.markExpired).toHaveBeenCalledWith(
            "twitter_session",
        );
    });

    // ── Test #6 ──
    it("handleCredentialExpired logs audit event", async () => {
        await handleCredentialExpired(
            mockManager,
            "twitter_session",
            mockAudit,
        );

        expect(mockAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: "credential.expired",
                metadata: expect.objectContaining({
                    credential_id: "twitter_session",
                    detection_method: "ipc",
                }),
            }),
        );
    });

    // ── Test #8 ──
    it("prepareCredentialsForIPC audit does NOT contain secret value (SI-20)", () => {
        const secretValue = "super-secret-api-key-12345";
        vi.mocked(mockManager.getForIPC).mockReturnValueOnce(secretValue);

        prepareCredentialsForIPC(
            mockManager,
            ["twitter_session"],
            mockAudit,
        );

        expect(mockAudit).toHaveBeenCalledTimes(1);
        const auditCall = mockAudit.mock.calls[0][0] as AuditEntry;
        const serialized = JSON.stringify(auditCall);
        expect(serialized).not.toContain(secretValue);
        expect(auditCall.action).toBe("credential.ipc_delivered");
    });
});

// ════════════════════════════════════════════════════════════════
// IpcManager Integration Test (#7)
// ════════════════════════════════════════════════════════════════

describe("Shell 12 M2: IpcManager — credential_expired callback", () => {
    const NODE_PATH = process.execPath;

    // ── Test #7 ──
    it("credential_expired message from child fires onCredentialExpired callback", async () => {
        const ipc = new IpcManager();
        const expiredIds: string[] = [];

        // Inline script: emit credential_expired then done, then exit
        const script = [
            `process.stdout.write(JSON.stringify({type:"credential_expired",credential_id:"twitter_session"})+"\\n");`,
            `process.stdout.write(JSON.stringify({type:"done",stats:{postsScraped:0,errorsEncountered:0,durationMs:10}})+"\\n");`,
            `process.exit(0);`,
        ].join("");

        const cbs: IpcCallbacks = {
            onPost: vi.fn(),
            onError: vi.fn(),
            onDone: vi.fn(),
            onCrash: vi.fn(),
            onHeartbeatTimeout: vi.fn(),
            onLineDropped: vi.fn(),
            onCredentialExpired: (credentialId: string) => {
                expiredIds.push(credentialId);
            },
        };

        const result = await ipc.runSession(
            {
                command: NODE_PATH,
                args: ["-e", script],
                heartbeatTimeoutMs: 5_000,
                env: { PATH: process.env.PATH ?? "" },
            },
            cbs,
        );

        expect(result.status).toBe("completed");
        expect(expiredIds).toHaveLength(1);
        expect(expiredIds[0]).toBe("twitter_session");
    });
});
