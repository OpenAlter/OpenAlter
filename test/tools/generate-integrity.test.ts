// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 0 — Manifest Generator Tests
 *
 * Uses temp directories with known files to test hash generation,
 * determinism, and file exclusion. Does NOT hash actual project source.
 *
 * @module test/tools/generate-integrity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { hashFile, walkDir, getDbSchemaInfo, generateManifest } from "../../tools/generate-integrity.js";
import type { IntegrityManifest } from "../../src/types/integrity.js";

// ═══════════════════════════════════════════════════════════════
// Test Helpers
// ═══════════════════════════════════════════════════════════════

const TEST_DIR = join(import.meta.dirname, ".tmp-gen-test");

function createTestFile(relPath: string, content: string): string {
    const absPath = join(TEST_DIR, relPath);
    mkdirSync(join(absPath, ".."), { recursive: true });
    writeFileSync(absPath, content);
    return absPath;
}

function sha256(content: string): string {
    return createHash("sha256").update(Buffer.from(content)).digest("hex");
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 7 Module 0 — Manifest Generator", () => {
    beforeEach(() => {
        mkdirSync(TEST_DIR, { recursive: true });
    });

    afterEach(() => {
        rmSync(TEST_DIR, { recursive: true, force: true });
    });

    // ── hashFile ──────────────────────────────────────────────

    describe("hashFile", () => {
        it("computes SHA-256 of file content", () => {
            const path = createTestFile("test.txt", "hello world");
            const hash = hashFile(path);
            expect(hash).toBe(sha256("hello world"));
        });

        it("returns different hash for different content", () => {
            const path1 = createTestFile("a.txt", "content A");
            const path2 = createTestFile("b.txt", "content B");
            expect(hashFile(path1)).not.toBe(hashFile(path2));
        });

        it("handles binary content consistently", () => {
            const path = join(TEST_DIR, "binary.bin");
            const buf = Buffer.from([0x00, 0xff, 0x80, 0x7f]);
            writeFileSync(path, buf);
            const hash = hashFile(path);
            expect(hash).toBe(createHash("sha256").update(buf).digest("hex"));
        });
    });

    // ── walkDir ──────────────────────────────────────────────

    describe("walkDir", () => {
        it("collects .ts files from directory tree", () => {
            createTestFile("src/core/audit.ts", "code");
            createTestFile("src/core/index.ts", "code");
            createTestFile("src/server/app.ts", "code");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], []);
            expect(files).toHaveLength(3);
        });

        it("excludes .test.ts files", () => {
            createTestFile("src/core/audit.ts", "code");
            createTestFile("src/core/audit.test.ts", "test code");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], [".test.ts"]);
            expect(files).toHaveLength(1);
            expect(files[0]).toContain("audit.ts");
            expect(files[0]).not.toContain(".test.ts");
        });

        it("excludes .d.ts files", () => {
            createTestFile("src/types/foo.ts", "code");
            createTestFile("src/types/foo.d.ts", "declarations");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], [".d.ts"]);
            expect(files).toHaveLength(1);
        });

        it("skips node_modules directories", () => {
            createTestFile("src/node_modules/pkg/index.ts", "pkg code");
            createTestFile("src/real.ts", "code");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], []);
            expect(files).toHaveLength(1);
        });

        it("skips hidden directories", () => {
            createTestFile("src/.hidden/secret.ts", "hidden");
            createTestFile("src/visible.ts", "visible");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], []);
            expect(files).toHaveLength(1);
        });

        it("returns empty array for nonexistent directory", () => {
            const files = walkDir(join(TEST_DIR, "nonexistent"), [".ts"], []);
            expect(files).toEqual([]);
        });

        it("returns sorted results for determinism", () => {
            createTestFile("src/z.ts", "z");
            createTestFile("src/a.ts", "a");
            createTestFile("src/m.ts", "m");

            const files = walkDir(join(TEST_DIR, "src"), [".ts"], []);
            const basenames = files.map((f) => f.split("/").pop());
            expect(basenames).toEqual(["a.ts", "m.ts", "z.ts"]);
        });
    });

    // ── getDbSchemaInfo ───────────────────────────────────────

    describe("getDbSchemaInfo", () => {
        it("returns expected tables list", () => {
            const info = getDbSchemaInfo();
            expect(info.expected_tables).toContain("posts");
            expect(info.expected_tables).toContain("audit_log");
            expect(info.expected_tables).toContain("filter_results");
            expect(info.expected_tables).toContain("embeddings");
            expect(info.expected_tables).toContain("cycle_metrics");
            expect(info.expected_tables).toContain("feedback");
            expect(info.expected_tables).toContain("scheduler_state");
            expect(info.expected_tables).toContain("operator_feedback");
            expect(info.expected_tables).toContain("feedback_embeddings");
            expect(info.expected_tables).toContain("interest_profile");
            expect(info.expected_tables).toContain("source_priorities");
            expect(info.expected_tables).toContain("list_members");
            expect(info.expected_tables).toHaveLength(12);
        });

        it("returns expected triggers list", () => {
            const info = getDbSchemaInfo();
            expect(info.expected_triggers).toContain("audit_log_no_delete");
            expect(info.expected_triggers).toContain("audit_log_no_update");
            expect(info.expected_triggers).toContain("audit_log_json_check");
            expect(info.expected_triggers).toHaveLength(3);
        });

        it("produces deterministic schema hash", () => {
            const info1 = getDbSchemaInfo();
            const info2 = getDbSchemaInfo();
            expect(info1.schema_hash).toBe(info2.schema_hash);
        });
    });

    // ── generateManifest ─────────────────────────────────────

    describe("generateManifest", () => {
        it("creates a valid manifest structure", () => {
            // Create a minimal project structure
            createTestFile("src/core/audit.ts", "export const x = 1;");
            createTestFile("src/types/index.ts", "export type A = string;");
            writeFileSync(join(TEST_DIR, "pnpm-lock.yaml"), "lockfile: true");

            const manifest = generateManifest(TEST_DIR);

            expect(manifest.version).toBe("0.1.0");
            expect(manifest.generator).toBe("shell-integrity-gen v1.0");
            expect(manifest.generated_at).toBeTruthy();
            expect(manifest.entries).toBeTruthy();
            expect(manifest.entries.source).toBeTruthy();
            expect(manifest.entries.dependencies).toBeTruthy();
            expect(manifest.entries.db_schema).toBeTruthy();
            expect(manifest.signature).toBeNull();
        });

        it("hashes source .ts files correctly", () => {
            const content = "export const audit = true;";
            createTestFile("src/core/audit.ts", content);

            const manifest = generateManifest(TEST_DIR);
            const entry = manifest.entries.source["src/core/audit.ts"];

            expect(entry).toBeTruthy();
            expect(entry.sha256).toBe(sha256(content));
            expect(entry.size).toBe(Buffer.byteLength(content));
        });

        it("detects file content changes", () => {
            createTestFile("src/core/audit.ts", "version 1");
            const manifest1 = generateManifest(TEST_DIR);

            writeFileSync(join(TEST_DIR, "src/core/audit.ts"), "version 2");
            const manifest2 = generateManifest(TEST_DIR);

            expect(manifest1.entries.source["src/core/audit.ts"].sha256)
                .not.toBe(manifest2.entries.source["src/core/audit.ts"].sha256);
        });

        it("is idempotent — same files produce same hashes", () => {
            createTestFile("src/core/audit.ts", "stable content");
            createTestFile("src/types/index.ts", "stable types");

            const manifest1 = generateManifest(TEST_DIR);
            const manifest2 = generateManifest(TEST_DIR);

            expect(manifest1.entries.source).toEqual(manifest2.entries.source);
        });

        it("excludes .test.ts files from source section", () => {
            createTestFile("src/core/audit.ts", "code");
            createTestFile("src/core/audit.test.ts", "test");

            const manifest = generateManifest(TEST_DIR);
            expect(manifest.entries.source["src/core/audit.ts"]).toBeTruthy();
            expect(manifest.entries.source["src/core/audit.test.ts"]).toBeUndefined();
        });

        it("includes compiled section when dist/ exists", () => {
            createTestFile("src/core/audit.ts", "code");
            createTestFile("dist/core/audit.js", "compiled code");

            const manifest = generateManifest(TEST_DIR);
            expect(manifest.entries.compiled).toBeTruthy();
            expect(manifest.entries.compiled!["dist/core/audit.js"]).toBeTruthy();
        });

        it("omits compiled section when no dist/", () => {
            createTestFile("src/core/audit.ts", "code");

            const manifest = generateManifest(TEST_DIR);
            expect(manifest.entries.compiled).toBeUndefined();
        });

        it("includes pnpm-lock.yaml hash in dependencies", () => {
            createTestFile("src/core/audit.ts", "code");
            writeFileSync(join(TEST_DIR, "pnpm-lock.yaml"), "lockfile content");

            const manifest = generateManifest(TEST_DIR);
            expect(manifest.entries.dependencies["pnpm-lock.yaml"]).toBeTruthy();
            expect(manifest.entries.dependencies["pnpm-lock.yaml"].sha256)
                .toBe(sha256("lockfile content"));
        });

        it("includes db_schema section", () => {
            createTestFile("src/core/audit.ts", "code");
            const manifest = generateManifest(TEST_DIR);

            expect(manifest.entries.db_schema.expected_tables.length).toBeGreaterThan(0);
            expect(manifest.entries.db_schema.expected_triggers.length).toBeGreaterThan(0);
            expect(manifest.entries.db_schema.schema_hash).toBeTruthy();
        });
    });
});
