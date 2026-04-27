// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 1 — Integrity Checker Tests
 *
 * Tests each sub-check independently with mock manifests
 * and temp directories. Does NOT depend on actual project source.
 *
 * @module test/core/integrity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
    detectExecutionMode,
    checkSourceIntegrity,
    checkGuardianIntegrity,
    checkLockfileIntegrity,
    checkConfigIntegrity,
    checkDatabaseSchema,
    checkRootOfTrust,
    runIntegrityChecks,
    type IntegrityCheckOptions,
} from "../../src/core/integrity.js";
import type {
    IntegrityManifest,
    FileEntry,
    ExecutionMode,
} from "../../src/types/integrity.js";

type DbLike = IntegrityCheckOptions["db"];

// ═══════════════════════════════════════════════════════════════
// Test Helpers
// ═══════════════════════════════════════════════════════════════

const TEST_DIR = join(import.meta.dirname, ".tmp-integrity-test");

function createTestFile(relPath: string, content: string): string {
    const absPath = join(TEST_DIR, relPath);
    mkdirSync(join(absPath, ".."), { recursive: true });
    writeFileSync(absPath, content);
    return absPath;
}

function sha256(content: string): string {
    return createHash("sha256").update(Buffer.from(content)).digest("hex");
}

function makeFileEntry(content: string): FileEntry {
    return {
        sha256: sha256(content),
        size: Buffer.byteLength(content),
    };
}

/** Create a minimal valid manifest for testing. */
function createMockManifest(overrides: Partial<IntegrityManifest> = {}): IntegrityManifest {
    return {
        version: "0.1.0",
        generated_at: new Date().toISOString(),
        generator: "test",
        entries: {
            source: {},
            dependencies: {},
            db_schema: {
                expected_tables: ["posts", "audit_log"],
                expected_triggers: ["audit_log_no_delete"],
                schema_hash: createHash("sha256")
                    .update("TABLE:audit_log\nTABLE:posts\nTRIGGER:audit_log_no_delete")
                    .digest("hex"),
            },
        },
        signature: null,
        ...overrides,
    };
}

const SOURCE_MODE: ExecutionMode = {
    mode: "source",
    codeDir: join(TEST_DIR, "src"),
    extensions: [".ts"],
};

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 7 Module 1 — Integrity Checker", () => {
    beforeEach(() => {
        mkdirSync(TEST_DIR, { recursive: true });
    });

    afterEach(() => {
        rmSync(TEST_DIR, { recursive: true, force: true });
    });

    // ── detectExecutionMode ───────────────────────────────────

    describe("detectExecutionMode", () => {
        it("returns 'source' when src/core/integrity.ts exists", () => {
            createTestFile("src/core/integrity.ts", "code");
            const mode = detectExecutionMode(TEST_DIR);
            expect(mode.mode).toBe("source");
            expect(mode.extensions).toEqual([".ts"]);
        });

        it("returns 'compiled' when only dist/ exists", () => {
            createTestFile("dist/core/integrity.js", "compiled");
            const mode = detectExecutionMode(TEST_DIR);
            expect(mode.mode).toBe("compiled");
            expect(mode.extensions).toEqual([".js"]);
        });
    });

    // ── checkSourceIntegrity ──────────────────────────────────

    describe("checkSourceIntegrity", () => {
        it("all files match → no results (pass)", async () => {
            const content = "export const x = 1;";
            createTestFile("src/core/audit.ts", content);

            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    source: { "src/core/audit.ts": makeFileEntry(content) },
                },
            });

            const results = await checkSourceIntegrity(manifest, SOURCE_MODE, TEST_DIR);
            expect(results).toHaveLength(0);
        });

        it("modified source file → CRITICAL", async () => {
            createTestFile("src/core/audit.ts", "modified content");

            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    source: { "src/core/audit.ts": makeFileEntry("original content") },
                },
            });

            const results = await checkSourceIntegrity(manifest, SOURCE_MODE, TEST_DIR);
            expect(results.some(r => r.severity === "critical" && r.reason === "File hash mismatch")).toBe(true);
        });

        it("missing source file → CRITICAL", async () => {
            // Don't create the file
            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    source: { "src/core/missing.ts": makeFileEntry("content") },
                },
            });

            const results = await checkSourceIntegrity(manifest, SOURCE_MODE, TEST_DIR);
            expect(results.some(r => r.severity === "critical" && r.reason === "File missing from disk")).toBe(true);
        });

        it("new file not in manifest → WARNING", async () => {
            const content = "original";
            createTestFile("src/core/audit.ts", content);
            createTestFile("src/core/newfile.ts", "new stuff");

            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    source: { "src/core/audit.ts": makeFileEntry(content) },
                },
            });

            const results = await checkSourceIntegrity(manifest, SOURCE_MODE, TEST_DIR);
            expect(results.some(r => r.severity === "warning" && r.path === "src/core/newfile.ts")).toBe(true);
        });

        it("missing source section for exec mode → CRITICAL", async () => {
            const manifest = createMockManifest();
            // manifest has empty source section but we check compiled mode
            const compiledMode: ExecutionMode = {
                mode: "compiled",
                codeDir: join(TEST_DIR, "dist"),
                extensions: [".js"],
            };

            const results = await checkSourceIntegrity(manifest, compiledMode, TEST_DIR);
            expect(results.some(r => r.severity === "critical" && r.reason.includes("compiled"))).toBe(true);
        });
    });

    // ── checkGuardianIntegrity ────────────────────────────────

    describe("checkGuardianIntegrity", () => {
        it("no guardian section + no dir → no results", async () => {
            const manifest = createMockManifest();
            const results = await checkGuardianIntegrity(manifest, TEST_DIR);
            expect(results).toHaveLength(0);
        });

        it("no guardian section but dir exists → INFO", async () => {
            createTestFile("guardian/src/health.ts", "code");
            const manifest = createMockManifest();
            const results = await checkGuardianIntegrity(manifest, TEST_DIR);
            expect(results.some(r => r.severity === "info")).toBe(true);
        });
    });

    // ── checkLockfileIntegrity ────────────────────────────────

    describe("checkLockfileIntegrity", () => {
        it("lockfile matches → no results", () => {
            const content = "lockfile content";
            writeFileSync(join(TEST_DIR, "pnpm-lock.yaml"), content);

            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    dependencies: { "pnpm-lock.yaml": makeFileEntry(content) },
                },
            });

            const results = checkLockfileIntegrity(manifest, TEST_DIR);
            expect(results).toHaveLength(0);
        });

        it("lockfile hash mismatch → WARNING", () => {
            writeFileSync(join(TEST_DIR, "pnpm-lock.yaml"), "new lockfile");

            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    dependencies: { "pnpm-lock.yaml": makeFileEntry("old lockfile") },
                },
            });

            const results = checkLockfileIntegrity(manifest, TEST_DIR);
            expect(results.some(r => r.severity === "warning")).toBe(true);
        });

        it("missing lockfile → CRITICAL", () => {
            const manifest = createMockManifest({
                entries: {
                    ...createMockManifest().entries,
                    dependencies: { "pnpm-lock.yaml": makeFileEntry("content") },
                },
            });

            const results = checkLockfileIntegrity(manifest, TEST_DIR);
            expect(results.some(r => r.severity === "critical")).toBe(true);
        });
    });

    // ── checkConfigIntegrity ─────────────────────────────────

    describe("checkConfigIntegrity", () => {
        it("missing config dir → INFO", () => {
            const results = checkConfigIntegrity(join(TEST_DIR, "config"));
            expect(results.some(r => r.severity === "info")).toBe(true);
        });

        it("existing config dir with files → no results", () => {
            createTestFile("config/operator.yaml", "config: true");
            createTestFile("config/filters.yaml", "filters: true");

            const results = checkConfigIntegrity(join(TEST_DIR, "config"));
            expect(results).toHaveLength(0);
        });
    });

    // ── checkDatabaseSchema ──────────────────────────────────

    describe("checkDatabaseSchema", () => {
        it("missing DB table → CRITICAL", () => {
            const db = new Database(":memory:");
            db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY)");
            // Missing audit_log

            const manifest = createMockManifest();
            const results = checkDatabaseSchema(db as unknown as NonNullable<DbLike>, manifest);
            expect(results.some(r =>
                r.severity === "critical" && r.reason.includes("audit_log") && r.reason.includes("missing"),
            )).toBe(true);
            db.close();
        });

        it("unexpected DB table → WARNING", () => {
            const db = new Database(":memory:");
            db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY)");
            db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY)");
            db.exec("CREATE TABLE mysterious_table (id TEXT)");

            const manifest = createMockManifest();
            const results = checkDatabaseSchema(db as unknown as NonNullable<DbLike>, manifest);
            expect(results.some(r =>
                r.severity === "warning" && r.reason.includes("mysterious_table"),
            )).toBe(true);
            db.close();
        });

        it("missing trigger → CRITICAL", () => {
            const db = new Database(":memory:");
            db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY)");
            db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY)");
            // No triggers created

            const manifest = createMockManifest();
            const results = checkDatabaseSchema(db as unknown as NonNullable<DbLike>, manifest);
            expect(results.some(r =>
                r.severity === "critical" && r.reason.includes("audit_log_no_delete") && r.reason.includes("missing"),
            )).toBe(true);
            db.close();
        });

        it("all tables and triggers present → schema hash matches", () => {
            const db = new Database(":memory:");
            db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY)");
            db.exec("CREATE TABLE audit_log (id INTEGER PRIMARY KEY)");
            db.exec(`
                CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
                BEGIN SELECT RAISE(ABORT, 'no delete'); END;
            `);

            const manifest = createMockManifest();
            const results = checkDatabaseSchema(db as unknown as NonNullable<DbLike>, manifest);
            // No critical for tables/triggers, schema hash should match
            const criticals = results.filter(r => r.severity === "critical");
            expect(criticals).toHaveLength(0);
            db.close();
        });
    });

    // ── checkRootOfTrust ─────────────────────────────────────

    describe("checkRootOfTrust", () => {
        it("generator in production (compiled mode) → WARNING", () => {
            createTestFile("tools/generate-integrity.ts", "generator code");
            const compiledMode: ExecutionMode = {
                mode: "compiled",
                codeDir: join(TEST_DIR, "dist"),
                extensions: [".js"],
            };

            const results = checkRootOfTrust(TEST_DIR, compiledMode);
            expect(results.some(r => r.severity === "warning")).toBe(true);
        });

        it("generator in source mode → no warning", () => {
            createTestFile("tools/generate-integrity.ts", "generator code");
            const results = checkRootOfTrust(TEST_DIR, SOURCE_MODE);
            expect(results).toHaveLength(0);
        });
    });

    // ── runIntegrityChecks ────────────────────────────────────

    describe("runIntegrityChecks", () => {
        it("no manifest → report with info (development mode)", async () => {
            const report = await runIntegrityChecks(
                join(TEST_DIR, "integrity.json"),
                { projectRoot: TEST_DIR },
            );
            expect(report.status).toBe("pass");
            expect(report.results.some(r => r.severity === "info" && r.reason.includes("development mode"))).toBe(true);
        });

        it("valid manifest with matching files → pass", async () => {
            const content = "export const x = 1;";
            createTestFile("src/core/integrity.ts", content);
            writeFileSync(join(TEST_DIR, "pnpm-lock.yaml"), "lockfile");

            const manifest = createMockManifest({
                entries: {
                    source: { "src/core/integrity.ts": makeFileEntry(content) },
                    dependencies: { "pnpm-lock.yaml": makeFileEntry("lockfile") },
                    db_schema: createMockManifest().entries.db_schema,
                },
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const report = await runIntegrityChecks(
                join(TEST_DIR, "integrity.json"),
                { projectRoot: TEST_DIR },
            );
            expect(report.status).toBe("pass");
            expect(report.manifest_version).toBe("0.1.0");
        });

        it("tampered file → fail", async () => {
            createTestFile("src/core/integrity.ts", "tampered");

            const manifest = createMockManifest({
                entries: {
                    source: { "src/core/integrity.ts": makeFileEntry("original") },
                    dependencies: {},
                    db_schema: createMockManifest().entries.db_schema,
                },
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const report = await runIntegrityChecks(
                join(TEST_DIR, "integrity.json"),
                { projectRoot: TEST_DIR },
            );
            expect(report.status).toBe("fail");
            expect(report.summary.critical).toBeGreaterThan(0);
        });

        it("completes in <200ms for reasonable file counts", async () => {
            // Create ~50 test files
            for (let i = 0; i < 50; i++) {
                createTestFile(`src/mod${i}/file.ts`, `content ${i}`);
            }
            createTestFile("src/core/integrity.ts", "self");

            const entries: Record<string, FileEntry> = {};
            for (let i = 0; i < 50; i++) {
                entries[`src/mod${i}/file.ts`] = makeFileEntry(`content ${i}`);
            }
            entries["src/core/integrity.ts"] = makeFileEntry("self");

            const manifest = createMockManifest({
                entries: {
                    source: entries,
                    dependencies: {},
                    db_schema: createMockManifest().entries.db_schema,
                },
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const report = await runIntegrityChecks(
                join(TEST_DIR, "integrity.json"),
                { projectRoot: TEST_DIR },
            );
            expect(report.duration_ms).toBeLessThan(200);
        });
    });
});
