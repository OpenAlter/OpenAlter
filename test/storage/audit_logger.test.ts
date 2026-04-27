// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 2 — Audit Logger Tests
 * 11 tests covering metadata sanitization, never-throws behavior,
 * all action/actor values, and TB-4 compliance.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import {
    AuditLogger,
    _sanitizeMetadataForTesting as sanitizeMetadata,
} from "../../src/storage/audit_logger.js";
import type {
    AuditAction,
    AuditActor,
} from "../../src/storage/audit_logger.js";

// ── Helpers ───────────────────────────────────────────────────

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell-audit-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeSetup(): {
    db: DatabaseManager;
    logger: AuditLogger;
    dir: string;
} {
    const dir = makeTmpDir();
    const db = new DatabaseManager(join(dir, "audit-test.db"));
    db.initialize();
    const logger = new AuditLogger(db);
    return { db, logger, dir };
}

// ── Tests ─────────────────────────────────────────────────────

describe("AuditLogger", () => {
    let db: DatabaseManager;
    let logger: AuditLogger;
    let testDir: string;

    beforeEach(() => {
        const result = makeSetup();
        db = result.db;
        logger = result.logger;
        testDir = result.dir;
    });

    afterEach(() => {
        try {
            db.close();
        } catch {
            /* already closed */
        }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── Basic Write (Tests 32-33) ─────────────────────────

    it("Test 32: Basic log write", () => {
        logger.log("system", "cycle_start");

        const raw = db.getRawDatabase();
        const rows = raw.prepare(`SELECT * FROM audit_log`).all() as Array<{
            actor: string;
            action: string;
        }>;
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("system");
        expect(rows[0].action).toBe("cycle_start");
    });

    it("Test 33: Metadata is written as JSON", () => {
        logger.log("operator", "config_update", "filters.yaml", {
            key: "value",
            count: 42,
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare(`SELECT metadata FROM audit_log WHERE action = ?`)
            .get("config_update") as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.key).toBe("value");
        expect(parsed.count).toBe(42);
    });

    // ── Metadata Sanitization (Tests 34-37) ───────────────

    it("Test 34: Redacted key — password", () => {
        logger.log("system", "cycle_start", undefined, {
            password: "secret123",
            safe_field: "visible",
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare(`SELECT metadata FROM audit_log`)
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.password).toBe("[REDACTED]");
        expect(parsed.safe_field).toBe("visible");
    });

    it("Test 35: Nested key sanitization", () => {
        logger.log("system", "cycle_start", undefined, {
            config: { api_key: "sk-xxx", normal: "ok" },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare(`SELECT metadata FROM audit_log`)
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.config.api_key).toBe("[REDACTED]");
        expect(parsed.config.normal).toBe("ok");
    });

    it("Test 36: NOT substring match — token_count is not redacted", () => {
        logger.log("system", "cycle_start", undefined, {
            token_count: 42,
            token: "sensitive-value",
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare(`SELECT metadata FROM audit_log`)
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        // "token_count" is NOT in denylist → preserved
        expect(parsed.token_count).toBe(42);
        // "token" IS in denylist → redacted
        expect(parsed.token).toBe("[REDACTED]");
    });

    it("Test 37: All 8 denylist keys are redacted", () => {
        const sensitiveData: Record<string, unknown> = {
            password: "p1",
            token: "t1",
            cookie: "c1",
            secret: "s1",
            api_key: "a1",
            api_token: "at1",
            session: "sess1",
            credential: "cred1",
        };

        const result = sanitizeMetadata(sensitiveData);
        for (const key of Object.keys(sensitiveData)) {
            expect(result[key]).toBe("[REDACTED]");
        }
    });

    // ── Never-throws (Tests 38-39) ────────────────────────

    it("Test 38: Never-throws — closed DB writes to stderr", () => {
        db.close();

        const stderrSpy = vi
            .spyOn(process.stderr, "write")
            .mockImplementation(() => true);

        // Should NOT throw even though DB is closed
        expect(() =>
            logger.log("system", "cycle_start"),
        ).not.toThrow();

        expect(stderrSpy).toHaveBeenCalledOnce();
        expect(stderrSpy.mock.calls[0][0]).toContain(
            "[AUDIT FALLBACK] Failed to write audit log",
        );

        stderrSpy.mockRestore();
    });

    it("Test 39: Never-throws — null metadata is OK", () => {
        expect(() =>
            logger.log("system", "cycle_complete"),
        ).not.toThrow();

        const raw = db.getRawDatabase();
        const row = raw
            .prepare(`SELECT metadata FROM audit_log`)
            .get() as { metadata: string | null };
        expect(row.metadata).toBeNull();
    });

    // ── Completeness (Tests 40-41) ────────────────────────

    it("Test 40: All 36 AuditAction values can be written", () => {
        const actions: AuditAction[] = [
            "config_update",
            "config_rollback",
            "scraper_start",
            "scraper_done",
            "scraper_crash",
            "scraper_timeout",
            "cycle_start",
            "cycle_complete",
            "guardian_patch_denied",
            "guardian_patch_approved",
            "guardian_patch_rejected",
            "credential_expired",
            "post_dropped",
            "validation_failure",
            "anomaly_detected",
            "model_loaded",
            "model_unloaded",
            "l1_filter_complete",
            "l1_embedding_error",
            "l2_process_complete",
            "l3_process_complete",
            "l2_validation_failure",
            "l3_validation_failure",
            "cycle_error",
            // Shell 3: Scheduler events
            "cycle_started",
            "cycle_completed",
            "cycle_empty",
            "cycle_failed",
            "scheduler_started",
            "scheduler_stopped",
            "scheduler_paused",
            "scheduler_resumed",
            // Shell 3: Feedback events
            "feedback_submitted",
            "post_rescued",
            // Shell 3: API events
            "api_auth_failure",
            "api_request",
        ];

        expect(actions.length).toBe(36);

        for (const action of actions) {
            expect(() =>
                logger.log("system", action),
            ).not.toThrow();
        }

        const raw = db.getRawDatabase();
        const count = raw
            .prepare(`SELECT COUNT(*) AS c FROM audit_log`)
            .get() as { c: number };
        expect(count.c).toBe(actions.length);
    });

    it("Test 41: All 4 AuditActor values can be written", () => {
        const actors: AuditActor[] = [
            "operator",
            "guardian",
            "system",
            "scraper",
        ];

        for (const actor of actors) {
            expect(() =>
                logger.log(actor, "cycle_start"),
            ).not.toThrow();
        }

        const raw = db.getRawDatabase();
        const count = raw
            .prepare(`SELECT COUNT(*) AS c FROM audit_log`)
            .get() as { c: number };
        expect(count.c).toBe(actors.length);
    });

    // ── TB-4 Compliance (Test 42) ─────────────────────────

    it("Test 42: TB-4 — AuditLogger calls ONLY insertAuditLog on DatabaseManager", () => {
        // Create a mock DatabaseManager to track method calls
        const calledMethods: string[] = [];
        const mockDb = new Proxy(
            {},
            {
                get(_target, prop: string) {
                    if (prop === "insertAuditLog") {
                        return (_entry: unknown) => {
                            calledMethods.push(prop);
                        };
                    }
                    return (..._args: unknown[]) => {
                        calledMethods.push(prop);
                    };
                },
            },
        ) as DatabaseManager;

        const testLogger = new AuditLogger(mockDb);

        testLogger.log("system", "cycle_start", "target", {
            key: "value",
        });

        // Only insertAuditLog should have been called
        expect(calledMethods).toEqual(["insertAuditLog"]);
    });

    // ── Shell 3 additions (Tests 43-44) ────────────────────

    it("Test 43: Shell 3 audit actions individually valid", () => {
        const shell3Actions: AuditAction[] = [
            "cycle_started",
            "cycle_completed",
            "cycle_empty",
            "cycle_failed",
            "scheduler_started",
            "scheduler_stopped",
            "scheduler_paused",
            "scheduler_resumed",
            "feedback_submitted",
            "post_rescued",
            "api_auth_failure",
        ];

        for (const action of shell3Actions) {
            expect(() =>
                logger.log("system", action, "test"),
            ).not.toThrow();
        }

        const raw = db.getRawDatabase();
        const count = raw
            .prepare(`SELECT COUNT(*) AS c FROM audit_log`)
            .get() as { c: number };
        expect(count.c).toBe(shell3Actions.length);
    });

    it("Test 44: api_token key is redacted by denylist", () => {
        const result = sanitizeMetadata({
            api_token: "super-secret-value",
            safe_field: "visible",
        });
        // "api_token" IS now in denylist — must be redacted
        expect(result.api_token).toBe("[REDACTED]");
        expect(result.safe_field).toBe("visible");

        // Verify nested "token" key is also redacted
        const result2 = sanitizeMetadata({
            config: { token: "bearer-xyz" },
            api_token: "some-value",
        });
        expect((result2.config as Record<string, unknown>).token).toBe("[REDACTED]");
        expect(result2.api_token).toBe("[REDACTED]");
    });
});
