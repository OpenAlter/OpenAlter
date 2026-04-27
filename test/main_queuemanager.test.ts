// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 M0 — QueueManager Wiring Tests
 *
 * Verifies that QueueManager is correctly instantiated and wired
 * in the application startup sequence. Tests the three critical fixes:
 * 1. QueueManager passed to RouteDependencies → outbound endpoints work
 * 2. onWriteResult dispatched to QueueManager handler
 * 3. sendWriteCommand closure works with/without active Docker session
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { createApp } from "../src/server/app.js";
import { outboundRouter } from "../src/server/routes/outbound.js";
import type { AppDependencies } from "../src/server/types.js";
import type { RouteDependencies } from "../src/server/routes/types.js";
import {
    createQueueManager,
    computeTextHash,
    NoActiveSessionError,
} from "../src/engagement/queue_manager.js";
import type { QueueManager } from "../src/engagement/queue_manager.js";
import type { IpcWriteResultMessage } from "../src/schemas/ipc_messages.js";
import { DatabaseManager } from "../src/storage/database.js";
import { AuditLogger } from "../src/storage/audit_logger.js";

const TEST_TOKEN = "test-token-m0-wiring";

// ── Helpers ──────────────────────────────────────────────────

function createTestAppWithQueueManager(queueManager: QueueManager) {
    const mockDb = {
        getRawDatabase: vi.fn().mockReturnValue({
            prepare: vi.fn().mockReturnValue({ run: vi.fn() }),
        }),
    };
    const audit = { log: vi.fn() };

    const routeDeps: RouteDependencies = {
        db: mockDb as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        queueManager,
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: mockDb as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/outbound", outboundRouter(routeDeps));
        },
    };
    return { app: createApp(deps), audit };
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app)
        .get(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
}

function authPost(app: ReturnType<typeof createApp>, path: string, body?: Record<string, unknown>) {
    const req = request(app)
        .post(path)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
    if (body !== undefined) req.send(body);
    return req;
}

// ── Real DB setup for integration tests ──────────────────────

function createRealDbAndAudit() {
    const db = new DatabaseManager(":memory:");
    db.initialize();
    const audit = new AuditLogger(db);
    return { db, audit };
}

// ═══════════════════════════════════════════════════════════════
// Shell 15 M0 Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 15 M0: QueueManager Wiring", () => {
    let db: DatabaseManager;
    let audit: AuditLogger;

    beforeEach(() => {
        const setup = createRealDbAndAudit();
        db = setup.db;
        audit = setup.audit;
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
    });

    // Test #1: QueueManager in RouteDependencies → GET /outbound returns 200
    it("#1: GET /outbound returns 200 with wired QueueManager", async () => {
        const qm = createQueueManager(
            { enabled: false, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
            },
        );

        const { app } = createTestAppWithQueueManager(qm);
        const res = await authGet(app, "/api/v1/outbound");
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    // Test #2: GET /outbound/status returns enabled/daily_count fields
    it("#2: GET /outbound/status returns status with daily_count", async () => {
        const qm = createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
            },
        );

        const { app } = createTestAppWithQueueManager(qm);
        const res = await authGet(app, "/api/v1/outbound/status");
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty("enabled");
        expect(res.body).toHaveProperty("daily_count");
        expect(res.body).toHaveProperty("daily_limit", 10);
        expect(res.body).toHaveProperty("kill_switch_active", false);
    });

    // Test #3: GET /outbound/history returns array
    it("#3: GET /outbound/history returns empty array on fresh DB", async () => {
        const qm = createQueueManager(
            { enabled: false, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
            },
        );

        const { app } = createTestAppWithQueueManager(qm);
        const res = await authGet(app, "/api/v1/outbound/history");
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    // Test #4: onWriteResult dispatcher is captured during QueueManager construction
    it("#4: onWriteResult handler is registered at construction", () => {
        let capturedHandler: ((r: IpcWriteResultMessage) => void) | undefined;

        createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
                onWriteResult: (handler) => {
                    capturedHandler = handler;
                },
            },
        );

        expect(capturedHandler).toBeDefined();
    });

    // Test #5: write_result with unknown outbound_id → silently ignored
    it("#5: write_result with unknown outbound_id is silently ignored", () => {
        let capturedHandler: ((r: IpcWriteResultMessage) => void) | undefined;

        createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
                onWriteResult: (handler) => {
                    capturedHandler = handler;
                },
            },
        );

        const mockResult: IpcWriteResultMessage = {
            type: "write_result",
            outbound_id: 999,
            status: "success",
            platform: "twitter",
            comment_id: "tw_unknown",
        };

        // Should not throw — unknown outbound_id is silently ignored
        expect(() => capturedHandler!(mockResult)).not.toThrow();
    });

    // Test #6: approve() without sendWriteCommand → NoActiveSessionError
    it("#6: approve() without sendWriteCommand throws NoActiveSessionError", async () => {
        const qm = createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
                // sendWriteCommand: undefined → no active session
            },
        );

        // Insert a pending outbound entry
        db.insertOutboundEntry({
            platform: "twitter",
            target_post_id: "post_1",
            proposed_text: "Hello world",
            confidence: 0.9,
            viewpoint_topic: "test",
        });

        const hash = computeTextHash("Hello world");

        await expect(qm.approve(1, hash)).rejects.toThrow(NoActiveSessionError);
    });

    // Test #7: approve() with sendWriteCommand + write_result → success
    it("#7: approve() end-to-end with sendWriteCommand and write_result", async () => {
        const mockSendWrite = vi.fn();
        let capturedHandler: ((r: IpcWriteResultMessage) => void) | undefined;

        const qm = createQueueManager(
            { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" },
            {
                db,
                auditLogger: audit,
                outboundFilter: { operatorIdentity: {}, ethicalBoundaries: [], ollama: null },
                sendWriteCommand: mockSendWrite,
                onWriteResult: (handler) => {
                    capturedHandler = handler;
                },
            },
        );

        // Insert a pending outbound entry
        db.insertOutboundEntry({
            platform: "twitter",
            target_post_id: "post_1",
            proposed_text: "Hello world",
            confidence: 0.9,
            viewpoint_topic: "test",
        });

        const hash = computeTextHash("Hello world");

        // Start approve — it waits for write_result
        const approvePromise = qm.approve(1, hash);

        // Verify sendWriteCommand was called
        expect(mockSendWrite).toHaveBeenCalledOnce();
        const sentCmd = mockSendWrite.mock.calls[0][0];
        expect(sentCmd.cmd).toBe("post_comment");
        expect(sentCmd.outbound_id).toBe(1);
        expect(sentCmd.text).toBe("Hello world");

        // Simulate write_result arriving from Docker session
        capturedHandler!({
            type: "write_result",
            outbound_id: 1,
            status: "success",
            platform: "twitter",
            comment_id: "tw_new_123",
        });

        // Resolve the approve Promise
        const result = await approvePromise;
        expect(result.success).toBe(true);
        expect(result.comment_id).toBe("tw_new_123");

        // Verify DB was updated to 'sent'
        const entry = db.getOutboundEntry(1);
        expect(entry?.status).toBe("sent");
    });
});
