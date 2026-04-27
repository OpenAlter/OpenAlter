// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 4 — CI Guard: Audit Immutability Scan
 *
 * Grep-based codebase scan that fails if anyone adds
 * `DELETE FROM audit_log` or `UPDATE audit_log` to source code.
 * Protects the immutability invariant enforced by Module 0 triggers.
 *
 * Exclusion patterns:
 * - Trigger definitions (audit_log_no_delete, audit_log_no_update)
 * - This test file itself (self-reference)
 * - Future retention job placeholder
 *
 * @module test/ci/audit-immutability-scan
 */

import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { resolve } from "node:path";

const SRC_DIR = resolve(__dirname, "../../src");

/**
 * Run grep and return matching lines, or empty string if no matches.
 * `|| true` prevents non-zero exit code when grep finds nothing.
 */
function grepSrc(pattern: string): string[] {
    const result = execSync(
        `grep -rn "${pattern}" "${SRC_DIR}" --include="*.ts" || true`,
        { encoding: "utf-8" },
    );
    return result
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
}

describe("Audit Immutability CI Guard", () => {
    it("CI-1: no DELETE FROM audit_log in src/ (excluding trigger definitions)", () => {
        const hits = grepSrc("DELETE FROM audit_log");

        // Filter out legitimate occurrences:
        // - Trigger definition lines (contain trigger name)
        // - Retention job placeholder (future)
        const forbidden = hits
            .filter((line) => !line.includes("audit_log_no_delete")) // trigger def
            .filter((line) => !line.includes("retention"))           // future retention
            .filter((line) => !line.includes("AUDIT_TODO"));         // instrumentation TODO comments

        expect(
            forbidden,
            `Found forbidden DELETE FROM audit_log in src/:\n${forbidden.join("\n")}`,
        ).toEqual([]);
    });

    it("CI-2: no UPDATE audit_log in src/ (excluding trigger definitions)", () => {
        const hits = grepSrc("UPDATE audit_log");

        const forbidden = hits
            .filter((line) => !line.includes("audit_log_no_update")) // trigger def
            .filter((line) => !line.includes("AUDIT_TODO"));         // instrumentation TODO comments

        expect(
            forbidden,
            `Found forbidden UPDATE audit_log in src/:\n${forbidden.join("\n")}`,
        ).toEqual([]);
    });

    it("CI-3: AUDIT_TODO count matches expected (6 stubs for unimplemented components)", () => {
        const hits = grepSrc("AUDIT_TODO");

        // Filter out the header comment that just describes the grep target pattern
        const stubs = hits.filter(
            (line) => !line.includes("GREP TARGET"),
        );

        // 6 stubs:
        // #5 — credential_decrypted (instrumentation_todos.ts)
        // #6 — credential_stored (instrumentation_todos.ts)
        // #7 — scraper_start (scraper/adapter.ts)
        // #8 — scraper_done (scraper/adapter.ts)
        // #9 — login container (instrumentation_todos.ts)
        // #13 — health_check (instrumentation_todos.ts)
        const EXPECTED_TODO_COUNT = 6;

        expect(
            stubs.length,
            `Expected ${EXPECTED_TODO_COUNT} AUDIT_TODO stubs, found ${stubs.length}:\n${stubs.join("\n")}`,
        ).toBe(EXPECTED_TODO_COUNT);
    });
});
