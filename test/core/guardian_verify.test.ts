// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 2+3+4 — Startup Integration + Guardian + API Tests
 *
 * Tests for:
 * - CLI --skip-integrity flag
 * - Audit buffering mechanism
 * - Guardian cross-verification
 * - Dead Man Switch (panic file)
 * - Integrity API routes
 *
 * @module test/core/guardian-verify
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
    guardianVerifyCore,
    activateDeadManSwitch,
    checkPanicFile,
    acknowledgePanicFile,
    runGuardianCrossVerification,
    type GuardianVerifyResult,
} from "../../src/core/guardian_verify.js";
import type { IntegrityManifest, FileEntry } from "../../src/types/integrity.js";

// ═══════════════════════════════════════════════════════════════
// Test Helpers
// ═══════════════════════════════════════════════════════════════

const TEST_DIR = join(import.meta.dirname, ".tmp-guardian-test");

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

function createMockManifest(
    sourceEntries: Record<string, FileEntry> = {},
): IntegrityManifest {
    return {
        version: "0.1.0",
        generated_at: new Date().toISOString(),
        generator: "test",
        entries: {
            source: sourceEntries,
            dependencies: {},
            db_schema: {
                expected_tables: ["posts"],
                expected_triggers: [],
                schema_hash: "abc123",
            },
        },
        signature: null,
    };
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 7 Module 3 — Guardian Cross-Verification", () => {
    beforeEach(() => {
        mkdirSync(TEST_DIR, { recursive: true });
    });

    afterEach(() => {
        rmSync(TEST_DIR, { recursive: true, force: true });
    });

    // ── guardianVerifyCore ──────────────────────────────────

    describe("guardianVerifyCore", () => {
        it("no manifest → match=true (development mode)", () => {
            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(true);
            expect(result.coreManifestHash).toBe("none");
        });

        it("all files match → match=true", () => {
            const content = "export const x = 1;";
            createTestFile("src/core/audit.ts", content);

            const manifest = createMockManifest({
                "src/core/audit.ts": makeFileEntry(content),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(true);
            expect(result.failures).toHaveLength(0);
        });

        it("modified file → match=false with failure", () => {
            createTestFile("src/core/audit.ts", "tampered content");

            const manifest = createMockManifest({
                "src/core/audit.ts": makeFileEntry("original content"),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(false);
            expect(result.failures).toHaveLength(1);
            expect(result.failures[0].path).toBe("src/core/audit.ts");
            expect(result.failures[0].reason).toContain("Hash mismatch");
        });

        it("missing file → match=false", () => {
            const manifest = createMockManifest({
                "src/core/missing.ts": makeFileEntry("content"),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(false);
            expect(result.failures.some(f => f.reason === "File missing from disk")).toBe(true);
        });

        it("new file not in manifest → detected", () => {
            const content = "original";
            createTestFile("src/core/audit.ts", content);
            createTestFile("src/core/newfile.ts", "new stuff");

            const manifest = createMockManifest({
                "src/core/audit.ts": makeFileEntry(content),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(false);
            expect(result.failures.some(f => f.path === "src/core/newfile.ts")).toBe(true);
        });

        it("invalid manifest JSON → match=false", () => {
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                "not valid json{{{",
            );

            const result = guardianVerifyCore(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(false);
            expect(result.failures.some(f => f.reason.includes("parse"))).toBe(true);
        });
    });

    // ── Dead Man Switch ──────────────────────────────────────

    describe("activateDeadManSwitch", () => {
        it("creates .guardian-panic file with JSON content", () => {
            const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

            const result: GuardianVerifyResult = {
                match: false,
                coreManifestHash: "abc123",
                guardianComputedHash: "def456",
                failures: [{ path: "src/core/audit.ts", reason: "Hash mismatch" }],
                checkedAt: new Date().toISOString(),
            };

            activateDeadManSwitch(TEST_DIR, result);

            const panicPath = join(TEST_DIR, ".guardian-panic");
            expect(existsSync(panicPath)).toBe(true);

            const panicContent = JSON.parse(readFileSync(panicPath, "utf-8"));
            expect(panicContent.reason).toContain("cross-verification failed");
            expect(panicContent.failures).toHaveLength(1);
            expect(panicContent.guardian_manifest_hash).toBe("def456");

            // Verify stderr was called with PANIC
            expect(stderrSpy).toHaveBeenCalledWith(
                expect.stringContaining("GUARDIAN PANIC"),
            );

            stderrSpy.mockRestore();
        });
    });

    // ── checkPanicFile ────────────────────────────────────────

    describe("checkPanicFile", () => {
        it("no panic file → null", () => {
            expect(checkPanicFile(TEST_DIR)).toBeNull();
        });

        it("existing panic file → parsed content", () => {
            const content = {
                timestamp: "2025-01-01T00:00:00Z",
                reason: "test panic",
                failures: [],
                guardian_manifest_hash: "abc",
                core_manifest_hash: "def",
            };
            writeFileSync(
                join(TEST_DIR, ".guardian-panic"),
                JSON.stringify(content),
            );

            const result = checkPanicFile(TEST_DIR);
            expect(result).not.toBeNull();
            expect(result!.reason).toBe("test panic");
        });

        it("corrupt panic file → fallback content", () => {
            writeFileSync(join(TEST_DIR, ".guardian-panic"), "not json");

            const result = checkPanicFile(TEST_DIR);
            expect(result).not.toBeNull();
            expect(result!.reason).toContain("could not be parsed");
        });
    });

    // ── acknowledgePanicFile ──────────────────────────────────

    describe("acknowledgePanicFile", () => {
        it("renames panic file to .ack", () => {
            writeFileSync(
                join(TEST_DIR, ".guardian-panic"),
                JSON.stringify({ reason: "test" }),
            );

            const ackPath = acknowledgePanicFile(TEST_DIR);
            expect(ackPath).toBeTruthy();
            expect(ackPath!).toContain(".guardian-panic.");
            expect(ackPath!).toContain(".ack");

            // Original gone, ack exists
            expect(existsSync(join(TEST_DIR, ".guardian-panic"))).toBe(false);
            expect(existsSync(ackPath!)).toBe(true);
        });

        it("no panic file → null", () => {
            expect(acknowledgePanicFile(TEST_DIR)).toBeNull();
        });
    });

    // ── runGuardianCrossVerification ──────────────────────────

    describe("runGuardianCrossVerification", () => {
        it("match → no panic file created", () => {
            const content = "export const x = 1;";
            createTestFile("src/core/audit.ts", content);

            const manifest = createMockManifest({
                "src/core/audit.ts": makeFileEntry(content),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = runGuardianCrossVerification(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(true);
            expect(existsSync(join(TEST_DIR, ".guardian-panic"))).toBe(false);
        });

        it("mismatch → Dead Man Switch activates", () => {
            const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

            createTestFile("src/core/audit.ts", "tampered");

            const manifest = createMockManifest({
                "src/core/audit.ts": makeFileEntry("original"),
            });
            writeFileSync(
                join(TEST_DIR, "integrity.json"),
                JSON.stringify(manifest),
            );

            const result = runGuardianCrossVerification(
                join(TEST_DIR, "integrity.json"),
                TEST_DIR,
            );
            expect(result.match).toBe(false);
            expect(existsSync(join(TEST_DIR, ".guardian-panic"))).toBe(true);

            stderrSpy.mockRestore();
        });
    });
});
