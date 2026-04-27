// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 1 — Audit Core Tests
 * 15 tests covering createAuditLogger factory, sanitizeMetadata,
 * never-throws behavior, and backward compatibility.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import {
    createAuditLogger,
    sanitizeMetadata,
    type AuditFunction,
} from "../../src/core/audit.js";

// ── Helpers ───────────────────────────────────────────────────

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell-audit-core-${randomUUID()}`);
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

describe("Shell 4 Module 1 — Audit Core (createAuditLogger + sanitizeMetadata)", () => {
    let db: DatabaseManager;
    let testDir: string;
    let audit: AuditFunction;

    beforeEach(() => {
        const result = makeDbManager();
        db = result.db;
        testDir = result.dir;
        audit = createAuditLogger(db);
    });

    afterEach(() => {
        try {
            db.close();
        } catch {
            /* already closed */
        }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── Test 1: Basic write ──────────────────────────────

    it("Test 1: audit({ actor, action }) → record in DB", () => {
        audit({ actor: "system", action: "cycle_start" });

        const raw = db.getRawDatabase();
        const rows = raw.prepare("SELECT * FROM audit_log").all() as Array<{
            actor: string;
            action: string;
        }>;
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("system");
        expect(rows[0].action).toBe("cycle_start");
    });

    // ── Test 2: Sensitive key redaction ───────────────────

    it("Test 2: metadata { token: 'abc123' } → { token: '[REDACTED]' }", () => {
        audit({
            actor: "system",
            action: "test",
            metadata: { token: "abc123", safe: "visible" },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log")
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.token).toBe("[REDACTED]");
        expect(parsed.safe).toBe("visible");
    });

    // ── Test 3: False positive — legitimate key not redacted ─

    it("Test 3: { api_key_provider: 'ollama' } → value NOT redacted", () => {
        audit({
            actor: "system",
            action: "test",
            metadata: { api_key_provider: "ollama" },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log")
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.api_key_provider).toBe("ollama");
    });

    // ── Test 4: Nested object redaction ──────────────────

    it("Test 4: { nested: { password: 'secret' } } → nested redaction", () => {
        audit({
            actor: "system",
            action: "test",
            metadata: { nested: { password: "secret", safe: "ok" } },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log")
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.nested.password).toBe("[REDACTED]");
        expect(parsed.nested.safe).toBe("ok");
    });

    // ── Test 5: Array item redaction ─────────────────────

    it("Test 5: { items: [{ token: 'x' }] } → array item redacted", () => {
        audit({
            actor: "system",
            action: "test",
            metadata: { items: [{ token: "x", name: "ok" }] },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log")
            .get() as { metadata: string };
        const parsed = JSON.parse(row.metadata);
        expect(parsed.items[0].token).toBe("[REDACTED]");
        expect(parsed.items[0].name).toBe("ok");
    });

    // ── Test 6: Depth > 10 guard ─────────────────────────

    it("Test 6: deep nesting (depth > 10) → does not crash", () => {
        // Build deeply nested object (12 levels)
        let deep: Record<string, unknown> = { password: "secret" };
        for (let i = 0; i < 12; i++) {
            deep = { level: deep };
        }

        expect(() =>
            audit({
                actor: "system",
                action: "test",
                metadata: deep,
            }),
        ).not.toThrow();

        // Verify it was written
        const raw = db.getRawDatabase();
        const count = raw
            .prepare("SELECT COUNT(*) AS c FROM audit_log")
            .get() as { c: number };
        expect(count.c).toBe(1);
    });

    // ── Test 7: NULL metadata ────────────────────────────

    it("Test 7: no metadata → record in DB with metadata NULL", () => {
        audit({ actor: "system", action: "test" });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT metadata FROM audit_log")
            .get() as { metadata: string | null };
        expect(row.metadata).toBeNull();
    });

    // ── Test 8: JSON.stringify failure (BigInt) ──────────

    it("Test 8: BigInt in metadata → event written WITHOUT metadata + fallback", () => {
        const stderrSpy = vi
            .spyOn(process.stderr, "write")
            .mockImplementation(() => true);

        audit({
            actor: "system",
            action: "bigint_test",
            metadata: { value: BigInt(42) } as unknown as Record<
                string,
                unknown
            >,
        });

        stderrSpy.mockRestore();

        // Event should still be written (without metadata, fallback via target)
        const raw = db.getRawDatabase();
        const rows = raw
            .prepare("SELECT * FROM audit_log WHERE action = ?")
            .all("bigint_test") as Array<{
            actor: string;
            target: string | null;
            metadata: string | null;
        }>;
        expect(rows.length).toBe(1);
        expect(rows[0].metadata).toBeNull();
        expect(rows[0].target).toContain("metadata serialization failed");
    });

    // ── Test 9: Closed DB → stderr fallback ──────────────

    it("Test 9: closed DB → does not throw, stderr output", () => {
        db.close();

        const stderrSpy = vi
            .spyOn(process.stderr, "write")
            .mockImplementation(() => true);

        expect(() =>
            audit({ actor: "system", action: "test" }),
        ).not.toThrow();

        expect(stderrSpy).toHaveBeenCalledOnce();
        expect(stderrSpy.mock.calls[0][0]).toContain(
            "[AUDIT FALLBACK] Failed to write audit log",
        );

        stderrSpy.mockRestore();
    });

    // ── Test 10: Case-insensitive key matching ───────────

    it("Test 10: sanitizeMetadata({ Password: 'x' }) → { Password: '[REDACTED]' }", () => {
        const result = sanitizeMetadata({ Password: "x" }) as Record<
            string,
            unknown
        >;
        expect(result.Password).toBe("[REDACTED]");
    });

    // ── Test 11: Full denylist coverage ──────────────────

    it("Test 11: all 16 denylist keys are redacted", () => {
        const sensitiveData: Record<string, string> = {
            password: "p1",
            passwd: "p2",
            token: "t1",
            access_token: "at1",
            refresh_token: "rt1",
            cookie: "c1",
            cookies: "c2",
            secret: "s1",
            api_key: "ak1",
            api_secret: "as1",
            api_token: "apt1",
            session: "sess1",
            session_id: "sid1",
            authorization: "auth1",
            credential: "cred1",
            private_key: "pk1",
        };

        const result = sanitizeMetadata(sensitiveData) as Record<
            string,
            unknown
        >;
        for (const key of Object.keys(sensitiveData)) {
            expect(result[key]).toBe("[REDACTED]");
        }
    });

    // ── Test 12: Null passthrough ────────────────────────

    it("Test 12: sanitizeMetadata(null) → null", () => {
        expect(sanitizeMetadata(null)).toBeNull();
    });

    // ── Test 13: Primitive passthrough ───────────────────

    it("Test 13: sanitizeMetadata('string') → 'string'", () => {
        expect(sanitizeMetadata("string")).toBe("string");
        expect(sanitizeMetadata(42)).toBe(42);
        expect(sanitizeMetadata(true)).toBe(true);
    });

    // ── Test 14: Correct actor + action in DB ────────────

    it("Test 14: audit with actor='operator', action='config_update' → matches in DB", () => {
        audit({
            actor: "operator",
            action: "config_update",
            target: "filters.yaml",
            metadata: { section: "filters" },
        });

        const raw = db.getRawDatabase();
        const row = raw
            .prepare("SELECT * FROM audit_log")
            .get() as {
            actor: string;
            action: string;
            target: string;
            metadata: string;
        };
        expect(row.actor).toBe("operator");
        expect(row.action).toBe("config_update");
        expect(row.target).toBe("filters.yaml");
        expect(JSON.parse(row.metadata)).toEqual({ section: "filters" });
    });

    // ── Test 15: Sequential writes with auto-increment ───

    it("Test 15: two sequential audit() calls → both in DB with auto-increment ID", () => {
        audit({ actor: "system", action: "first_event" });
        audit({ actor: "guardian", action: "second_event" });

        const raw = db.getRawDatabase();
        const rows = raw
            .prepare("SELECT id, actor, action FROM audit_log ORDER BY id")
            .all() as Array<{ id: number; actor: string; action: string }>;
        expect(rows.length).toBe(2);
        expect(rows[0].actor).toBe("system");
        expect(rows[0].action).toBe("first_event");
        expect(rows[1].actor).toBe("guardian");
        expect(rows[1].action).toBe("second_event");
        expect(rows[1].id).toBeGreaterThan(rows[0].id);
    });
});
