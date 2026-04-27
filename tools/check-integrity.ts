// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 1 — CI Integrity Check Tool
 *
 * Loads integrity.json and runs all integrity checks.
 * Exit 0 = pass/warn, Exit 1 = fail (CRITICAL issues).
 *
 * Usage: pnpm run integrity:check
 *
 * @module tools/check-integrity
 */

import { join } from "node:path";
import { runIntegrityChecks } from "../src/core/integrity.js";

const PROJECT_ROOT = join(import.meta.dirname, "..");
const MANIFEST_PATH = join(PROJECT_ROOT, "integrity.json");

async function main(): Promise<void> {
    console.log("[integrity:check] Running integrity checks...");

    const report = await runIntegrityChecks(MANIFEST_PATH, {
        projectRoot: PROJECT_ROOT,
        // No DB or config checks in CI mode — those require runtime
    });

    // Print results
    for (const result of report.results) {
        const icon =
            result.severity === "critical" ? "🔴" :
            result.severity === "warning" ? "🟡" :
            "ℹ️";
        const pathStr = result.path ? ` [${result.path}]` : "";
        console.log(`  ${icon} ${result.severity.toUpperCase()}${pathStr}: ${result.reason}`);
        if (result.expected) console.log(`     expected: ${result.expected}`);
        if (result.actual) console.log(`     actual:   ${result.actual}`);
    }

    // Summary
    console.log("");
    console.log(`[integrity:check] Status: ${report.status.toUpperCase()}`);
    console.log(`[integrity:check] Mode: ${report.execution_mode.mode}`);
    console.log(`[integrity:check] Checks: ${report.summary.total_checks} total, ${report.summary.critical} critical, ${report.summary.warnings} warnings, ${report.summary.info} info`);
    console.log(`[integrity:check] Duration: ${report.duration_ms}ms`);

    // Exit code
    if (report.status === "fail") {
        console.log("[integrity:check] ❌ FAILED — integrity violations detected");
        process.exit(1);
    } else if (report.status === "warn") {
        console.log("[integrity:check] ⚠️  WARNINGS — review recommended");
        process.exit(0);
    } else {
        console.log("[integrity:check] ✅ PASSED");
        process.exit(0);
    }
}

main().catch((err) => {
    console.error("[integrity:check] Fatal error:", err);
    process.exit(1);
});
