// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 4 — Queue Manager Tests
 * Tests: 14
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    createQueueManager,
    computeTextHash,
    HashMismatchError,
    RateLimitError,
    EngagementDisabledError,
    NoActiveSessionError,
} from "../../src/engagement/queue_manager.js";
import type { QueueManager, QueueManagerDeps } from "../../src/engagement/queue_manager.js";
import type { IpcWriteResultMessage } from "../../src/schemas/ipc_messages.js";
import { DatabaseManager } from "../../src/storage/database.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import type { EngagementConfig } from "../../src/config/schemas.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ── Mock outbound filter ──────────────────────────────────────

vi.mock("../../src/outbound/filter.js", () => ({
    runOutboundFilter: vi.fn(),
    insertOutboundAudit: vi.fn(),
}));

import { runOutboundFilter } from "../../src/outbound/filter.js";

// ── Helpers ───────────────────────────────────────────────────

function makeMockAuditLogger(): AuditLogger {
    return { log: vi.fn() } as unknown as AuditLogger;
}

function makeConfig(overrides?: Partial<EngagementConfig>): EngagementConfig {
    return {
        enabled: true,
        max_daily: 10,
        threshold: 0.8,
        communication_style: "",
        ...overrides,
    };
}

function insertPending(db: DatabaseManager, text = "Hello world"): number {
    return db.insertOutboundEntry({
        platform: "twitter",
        target_post_id: "tw_123",
        target_comment_id: null,
        proposed_text: text,
        confidence: 0.9,
        viewpoint_topic: "AI",
        filter_report: null,
    });
}

// ── Test Suite ────────────────────────────────────────────────

describe("Shell 13 M4: QueueManager", () => {
    let db: DatabaseManager;
    let tmpDir: string;
    let auditLogger: AuditLogger;
    let writeResultHandlers: Array<(r: IpcWriteResultMessage) => void>;

    beforeEach(() => {
        tmpDir = mkdtempSync(join(tmpdir(), "shell13-m4-"));
        db = new DatabaseManager(join(tmpDir, "test.db"));
        db.initialize();
        auditLogger = makeMockAuditLogger();
        writeResultHandlers = [];
        vi.clearAllMocks();
    });

    afterEach(() => {
        db.close();
        rmSync(tmpDir, { recursive: true, force: true });
    });

    function makeDeps(overrides?: Partial<QueueManagerDeps>): QueueManagerDeps {
        return {
            db,
            auditLogger,
            outboundFilter: {
                operatorIdentity: {},
                ethicalBoundaries: [],
                ollama: null,
            },
            sendWriteCommand: vi.fn(),
            onWriteResult: (handler) => writeResultHandlers.push(handler),
            ...overrides,
        };
    }

    function makeManager(
        config?: Partial<EngagementConfig>,
        deps?: Partial<QueueManagerDeps>,
    ): QueueManager {
        return createQueueManager(makeConfig(config), makeDeps(deps));
    }

    // Test #1: getPending returns pending entries
    it("#1: getPending returns pending entries", () => {
        insertPending(db, "text 1");
        insertPending(db, "text 2");
        const manager = makeManager();
        const pending = manager.getPending();
        expect(pending).toHaveLength(2);
    });

    // Test #2: getStatus reflects rate limit state
    it("#2: getStatus shows correct daily count and limit", () => {
        const manager = makeManager({ max_daily: 5 });
        const status = manager.getStatus();
        expect(status.enabled).toBe(true);
        expect(status.daily_limit).toBe(5);
        expect(status.daily_count).toBe(0);
        expect(status.kill_switch_active).toBe(false);
    });

    // Test #3: approve — W3 hash match → success
    it("#3: W3 approve with correct hash succeeds", async () => {
        const id = insertPending(db, "Hello world");
        const hash = computeTextHash("Hello world");
        const manager = makeManager();

        const approvePromise = manager.approve(id, hash);

        // Simulate successful write_result
        writeResultHandlers[0]({
            type: "write_result",
            outbound_id: id,
            status: "success",
            platform: "twitter",
            comment_id: "tw_new_123",
            posted_at: new Date().toISOString(),
        });

        const result = await approvePromise;
        expect(result.success).toBe(true);
        expect(result.comment_id).toBe("tw_new_123");
        expect(db.getOutboundEntry(id)?.status).toBe("sent");
    });

    // Test #4: W3 hash mismatch → HashMismatchError
    it("#4: W3 hash mismatch throws HashMismatchError", async () => {
        const id = insertPending(db, "Original text");
        const wrongHash = computeTextHash("Different text");
        const manager = makeManager();

        await expect(manager.approve(id, wrongHash)).rejects.toThrow(
            HashMismatchError,
        );
        expect(db.getOutboundEntry(id)?.status).toBe("pending");
    });

    // Test #5: W2 rate limit → RateLimitError
    it("#5: W2 rate limit throws RateLimitError", async () => {
        // Fill queue to max_daily with 'approved' status
        for (let i = 0; i < 10; i++) {
            const oid = insertPending(db, `text ${i}`);
            db.updateOutboundEntry(oid, {
                status: "approved",
                operator_approved_at: new Date().toISOString(),
            });
        }

        const id = insertPending(db, "new text");
        const hash = computeTextHash("new text");
        const manager = makeManager({ max_daily: 10 });

        await expect(manager.approve(id, hash)).rejects.toThrow(
            RateLimitError,
        );
    });

    // Test #6: W7 kill switch → EngagementDisabledError
    it("#6: W7 kill switch throws EngagementDisabledError", async () => {
        const manager = makeManager();
        await manager.killSwitch();

        const id = insertPending(db, "text");
        const hash = computeTextHash("text");
        await expect(manager.approve(id, hash)).rejects.toThrow(
            EngagementDisabledError,
        );
    });

    // Test #7: write_result failure → status='failed'
    it("#7: write_result failure sets status to failed", async () => {
        const id = insertPending(db, "Hello world");
        const hash = computeTextHash("Hello world");
        const manager = makeManager();

        const approvePromise = manager.approve(id, hash);

        writeResultHandlers[0]({
            type: "write_result",
            outbound_id: id,
            status: "failed",
            platform: "twitter",
            error: "RATE_LIMITED",
        });

        const result = await approvePromise;
        expect(result.success).toBe(false);
        expect(result.error).toBe("RATE_LIMITED");
        expect(db.getOutboundEntry(id)?.status).toBe("failed");
        expect(db.getOutboundEntry(id)?.error_message).toBe("RATE_LIMITED");
    });

    // Test #8: edit re-runs outbound filter
    it("#8: edit re-runs outbound filter and updates entry", async () => {
        vi.mocked(runOutboundFilter).mockResolvedValueOnce({
            passed: true,
            scrubbed_text: "Edited [NAME] text",
            pii: { text: "Edited [NAME] text", actions: [{ type: "name_removed", original: "[REDACTED]", replacement: "[NAME]" }], piiDetected: true },
            metadata: { actions: [], timing_logged: false },
            boundary: { result: "pass", violated_boundary: null, confidence: 0, suggestion: null },
            action: "pass",
        });

        const id = insertPending(db, "Original");
        const manager = makeManager();
        const result = await manager.edit(id, "Edited name text");

        expect(result.boundary_blocked).toBe(false);
        expect(result.updated_text).toBe("Edited [NAME] text");
        expect(db.getOutboundEntry(id)?.final_text).toBe("Edited [NAME] text");
    });

    // Test #9: edit — boundary block
    it("#9: edit detects boundary block", async () => {
        vi.mocked(runOutboundFilter).mockResolvedValueOnce({
            passed: false,
            scrubbed_text: "blocked text",
            pii: { text: "blocked text", actions: [], piiDetected: false },
            metadata: { actions: [], timing_logged: false },
            boundary: { result: "block", violated_boundary: "no hate speech", confidence: 0.95, suggestion: null },
            action: "block",
        });

        const id = insertPending(db, "Original");
        const manager = makeManager();
        const result = await manager.edit(id, "offensive text");

        expect(result.boundary_blocked).toBe(true);
    });

    // Test #10: discard sets status and logs
    it("#10: discard sets status to discarded", async () => {
        const id = insertPending(db, "text");
        const manager = makeManager();
        await manager.discard(id);

        expect(db.getOutboundEntry(id)?.status).toBe("discarded");
        const logs = db.getWriteAuditLog(id);
        expect(logs.some((e) => e.action === "discarded")).toBe(true);
    });

    // Test #11: killSwitch discards all pending
    it("#11: killSwitch discards all pending entries", async () => {
        const id1 = insertPending(db, "text 1");
        const id2 = insertPending(db, "text 2");
        const manager = makeManager();

        const result = await manager.killSwitch();
        expect(result.discarded_count).toBe(2);
        expect(db.getOutboundEntry(id1)?.status).toBe("discarded");
        expect(db.getOutboundEntry(id2)?.status).toBe("discarded");
    });

    // Test #12: killSwitch logs write_audit_log
    it("#12: killSwitch logs kill_switch to write_audit_log", async () => {
        const id = insertPending(db, "text");
        const manager = makeManager();
        await manager.killSwitch();

        const auditEntries = db.getWriteAuditLog(id);
        expect(auditEntries.some((e) => e.action === "kill_switch")).toBe(true);
    });

    // Test #13: computeTextHash is deterministic 64-char
    it("#13: computeTextHash is deterministic and 64 chars", () => {
        const h1 = computeTextHash("hello world");
        const h2 = computeTextHash("hello world");
        expect(h1).toBe(h2);
        expect(h1).toHaveLength(64);

        // Different text → different hash
        const h3 = computeTextHash("different text");
        expect(h3).not.toBe(h1);
    });

    // Test #14: W5 approve logs 'approved' to write_audit_log
    it("#14: W5 approve logs 'approved' to write_audit_log", async () => {
        const id = insertPending(db, "Hello world");
        const hash = computeTextHash("Hello world");
        const manager = makeManager();

        const approvePromise = manager.approve(id, hash);

        writeResultHandlers[0]({
            type: "write_result",
            outbound_id: id,
            status: "success",
            platform: "twitter",
            comment_id: "tw_999",
        });

        await approvePromise;

        const auditEntries = db.getWriteAuditLog(id);
        expect(auditEntries.some((e) => e.action === "approved")).toBe(true);
        expect(auditEntries.some((e) => e.action === "sent")).toBe(true);
    });
});

describe("Shell 13 M4: NoActiveSessionError", () => {
    let db: DatabaseManager;
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = mkdtempSync(join(tmpdir(), "shell13-m4b-"));
        db = new DatabaseManager(join(tmpDir, "test.db"));
        db.initialize();
    });

    afterEach(() => {
        db.close();
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it("approve without sendWriteCommand throws NoActiveSessionError", async () => {
        const id = db.insertOutboundEntry({
            platform: "twitter",
            target_post_id: "tw_1",
            target_comment_id: null,
            proposed_text: "text",
            confidence: 0.9,
            viewpoint_topic: "AI",
            filter_report: null,
        });

        const manager = createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: { log: vi.fn() } as unknown as AuditLogger,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
                // sendWriteCommand: undefined → no session
            },
        );

        await expect(
            manager.approve(id, computeTextHash("text")),
        ).rejects.toThrow(NoActiveSessionError);
    });
});
