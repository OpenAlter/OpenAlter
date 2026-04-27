// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 0 — Audit Schema Upgrade Tests
 * 8 tests covering immutability triggers, JSON validity trigger,
 * non-destructive migration, and composite index usage.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";

// ── Helpers ───────────────────────────────────────────────────

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDbManager(): { db: DatabaseManager; dir: string } {
    const dir = makeTmpDir();
    const dbPath = join(dir, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return { db, dir };
}

// ── Tests ─────────────────────────────────────────────────────

describe("Shell 4 Module 0 — Audit Schema Upgrade", () => {
    let db: DatabaseManager;
    let testDir: string;

    beforeEach(() => {
        const result = makeDbManager();
        db = result.db;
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

    // ── Immutability Triggers ─────────────────────────────

    it("Test 1: DELETE FROM audit_log → SQLite error (audit_log_no_delete trigger)", () => {
        // Insert a row first
        db.insertAuditLog({
            actor: "system",
            action: "test_event",
            metadata: '{"key":"value"}',
        });

        const raw = db.getRawDatabase();
        expect(() =>
            raw.prepare("DELETE FROM audit_log WHERE actor = ?").run("system"),
        ).toThrow(/cannot be deleted/i);

        // Verify row still exists
        const count = (
            raw.prepare("SELECT COUNT(*) AS c FROM audit_log").get() as {
                c: number;
            }
        ).c;
        expect(count).toBe(1);
    });

    it("Test 2: UPDATE audit_log → SQLite error (audit_log_no_update trigger)", () => {
        db.insertAuditLog({
            actor: "system",
            action: "test_event",
            metadata: '{"key":"value"}',
        });

        const raw = db.getRawDatabase();
        expect(() =>
            raw
                .prepare(
                    "UPDATE audit_log SET action = ? WHERE actor = ?",
                )
                .run("modified", "system"),
        ).toThrow(/cannot be modified/i);

        // Verify row unchanged
        const row = raw
            .prepare("SELECT action FROM audit_log WHERE actor = ?")
            .get("system") as { action: string };
        expect(row.action).toBe("test_event");
    });

    // ── JSON Validity Trigger ─────────────────────────────

    it("Test 3: INSERT with invalid JSON metadata → SQLite error", () => {
        const raw = db.getRawDatabase();
        expect(() =>
            raw
                .prepare(
                    "INSERT INTO audit_log (actor, action, metadata) VALUES (?, ?, ?)",
                )
                .run("system", "test", "this is not json"),
        ).toThrow();
    });

    it("Test 4: INSERT with NULL metadata → success", () => {
        expect(() =>
            db.insertAuditLog({
                actor: "system",
                action: "test_event",
            }),
        ).not.toThrow();

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log WHERE action = ?")
            .get("test_event") as { metadata: string | null };
        expect(row.metadata).toBeNull();
    });

    it("Test 5: INSERT with valid JSON metadata → success", () => {
        const validJson = '{"key":"value","nested":{"a":1}}';
        expect(() =>
            db.insertAuditLog({
                actor: "system",
                action: "json_test",
                metadata: validJson,
            }),
        ).not.toThrow();

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log WHERE action = ?")
            .get("json_test") as { metadata: string };
        expect(JSON.parse(row.metadata)).toEqual({
            key: "value",
            nested: { a: 1 },
        });
    });

    // ── Non-destructive Migration ─────────────────────────

    it("Test 6: Re-run initialize() → existing data preserved (idempotent migration)", () => {
        // Insert data
        db.insertAuditLog({
            actor: "guardian",
            action: "anomaly_detected",
            metadata: '{"severity":"high"}',
        });

        // Re-initialize (simulates app restart)
        db.initialize();

        // Verify data still exists
        const raw = db.getRawDatabase();
        const rows = raw
            .prepare("SELECT * FROM audit_log")
            .all() as Array<{ actor: string; action: string }>;
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("guardian");
        expect(rows[0].action).toBe("anomaly_detected");
    });

    // ── Composite Indexes ─────────────────────────────────

    it("Test 7: EXPLAIN QUERY PLAN for actor + created_at → uses idx_audit_log_actor_created", () => {
        const raw = db.getRawDatabase();
        const plan = raw
            .prepare(
                "EXPLAIN QUERY PLAN SELECT * FROM audit_log WHERE actor = ? ORDER BY created_at DESC",
            )
            .all("system") as Array<{ detail: string }>;

        const planText = plan.map((p) => p.detail).join(" ");
        expect(planText).toMatch(/idx_audit_log_actor_created/);
    });

    it("Test 8: EXPLAIN QUERY PLAN for action + created_at → uses idx_audit_log_action_created", () => {
        const raw = db.getRawDatabase();
        const plan = raw
            .prepare(
                "EXPLAIN QUERY PLAN SELECT * FROM audit_log WHERE action = ? ORDER BY created_at DESC",
            )
            .all("cycle_start") as Array<{ detail: string }>;

        const planText = plan.map((p) => p.detail).join(" ");
        expect(planText).toMatch(/idx_audit_log_action_created/);
    });
});
