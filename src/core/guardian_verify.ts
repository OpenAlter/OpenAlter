// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 3 — Guardian Cross-Verification
 *
 * Module-based independent integrity verification by Guardian.
 * Guardian independently hashes source files and compares with the manifest.
 * On failure: writes `.guardian-panic` file + stderr PANIC message.
 *
 * Dead Man Switch: three-layer defense
 * 1. Return value (can be ignored by compromised Core)
 * 2. `.guardian-panic` file on disk (operator finds manually)
 * 3. `process.stderr.write()` PANIC (visible in terminal, Core cannot suppress)
 *
 * @module core/guardian_verify
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname } from "node:path";
import type { IntegrityManifest, IntegrityReport } from "../types/integrity.js";

// ═══════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════

export interface GuardianVerifyResult {
    match: boolean;
    coreManifestHash: string;
    guardianComputedHash: string;
    failures: Array<{ path: string; reason: string }>;
    checkedAt: string;
}

export interface GuardianPanicContent {
    timestamp: string;
    reason: string;
    failures: Array<{ path: string; reason: string }>;
    guardian_manifest_hash: string;
    core_manifest_hash: string;
}

// ═══════════════════════════════════════════════════════════════
// Utilities (independent from core/integrity.ts — intentional duplication)
// ═══════════════════════════════════════════════════════════════

function hashFile(filePath: string): string {
    const content = readFileSync(filePath);
    return createHash("sha256").update(content).digest("hex");
}

function walkDir(dir: string, extensions: string[], excludePatterns: string[]): string[] {
    const results: string[] = [];
    if (!existsSync(dir)) return results;

    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
            results.push(...walkDir(fullPath, extensions, excludePatterns));
        } else if (entry.isFile()) {
            const ext = extname(entry.name);
            if (!extensions.includes(ext)) continue;
            if (excludePatterns.some((p) => entry.name.endsWith(p))) continue;
            results.push(fullPath);
        }
    }
    return results.sort();
}

// ═══════════════════════════════════════════════════════════════
// Guardian Independent Verification
// ═══════════════════════════════════════════════════════════════

/**
 * Guardian independently hashes all source files and compares with the manifest.
 * This function duplicates hash logic intentionally — if Core's integrity.ts
 * is compromised, this function still uses its own code path.
 */
export function guardianVerifyCore(
    manifestPath: string,
    projectRoot: string,
): GuardianVerifyResult {
    const checkedAt = new Date().toISOString();

    // No manifest → cannot verify
    if (!existsSync(manifestPath)) {
        return {
            match: true, // development mode — no mismatch
            coreManifestHash: "none",
            guardianComputedHash: "none",
            failures: [],
            checkedAt,
        };
    }

    // Load manifest
    let manifest: IntegrityManifest;
    try {
        const raw = readFileSync(manifestPath, "utf-8");
        manifest = JSON.parse(raw) as IntegrityManifest;
    } catch {
        return {
            match: false,
            coreManifestHash: "parse_error",
            guardianComputedHash: "none",
            failures: [{ path: manifestPath, reason: "Failed to parse manifest" }],
            checkedAt,
        };
    }

    // Compute manifest hash (of the raw file) — this is the "Core's hash"
    const manifestRaw = readFileSync(manifestPath);
    const coreManifestHash = createHash("sha256").update(manifestRaw).digest("hex");

    // Independently hash all source files
    const failures: Array<{ path: string; reason: string }> = [];
    const sourceSection = manifest.entries.source;

    if (sourceSection) {
        // Hash every file in the source section
        for (const [relPath, entry] of Object.entries(sourceSection)) {
            const absPath = join(projectRoot, relPath);
            if (!existsSync(absPath)) {
                failures.push({ path: relPath, reason: "File missing from disk" });
                continue;
            }
            const hash = hashFile(absPath);
            if (hash !== entry.sha256) {
                failures.push({ path: relPath, reason: `Hash mismatch: expected ${entry.sha256.substring(0, 16)}... got ${hash.substring(0, 16)}...` });
            }
        }

        // Check for unexpected files
        const srcDir = join(projectRoot, "src");
        const currentFiles = walkDir(srcDir, [".ts"], [".test.ts", ".d.ts", ".map"]);
        for (const file of currentFiles) {
            const relPath = relative(projectRoot, file);
            if (!(relPath in sourceSection)) {
                failures.push({ path: relPath, reason: "File not in manifest (new/untracked)" });
            }
        }
    }

    // Compute Guardian's own hash of all source file hashes (deterministic)
    const guardianHashInput = Object.keys(sourceSection ?? {})
        .sort()
        .map((key) => {
            const absPath = join(projectRoot, key);
            if (!existsSync(absPath)) return `${key}:MISSING`;
            return `${key}:${hashFile(absPath)}`;
        })
        .join("\n");
    const guardianComputedHash = createHash("sha256").update(guardianHashInput).digest("hex");

    return {
        match: failures.length === 0,
        coreManifestHash,
        guardianComputedHash,
        failures,
        checkedAt,
    };
}

// ═══════════════════════════════════════════════════════════════
// Dead Man Switch
// ═══════════════════════════════════════════════════════════════

const PANIC_FILE = ".guardian-panic";

/**
 * Activate the Dead Man Switch — three-layer defense.
 * Called when Guardian detects integrity failures that Core might ignore.
 */
export function activateDeadManSwitch(
    projectRoot: string,
    result: GuardianVerifyResult,
): void {
    const panicContent: GuardianPanicContent = {
        timestamp: result.checkedAt,
        reason: "Guardian cross-verification failed — source integrity compromised",
        failures: result.failures,
        guardian_manifest_hash: result.guardianComputedHash,
        core_manifest_hash: result.coreManifestHash,
    };

    // Layer 2: Write panic file to disk
    const panicPath = join(projectRoot, PANIC_FILE);
    writeFileSync(panicPath, JSON.stringify(panicContent, null, 2) + "\n");

    // Layer 3: stderr PANIC (Core cannot suppress)
    process.stderr.write(
        `\n🚨 GUARDIAN PANIC: Integrity verification FAILED!\n` +
        `   Failures: ${result.failures.length}\n` +
        `   Details written to: ${panicPath}\n` +
        `   Guardian hash: ${result.guardianComputedHash}\n` +
        `   Core hash: ${result.coreManifestHash}\n\n`,
    );
}

/**
 * Check if a panic file exists from a previous run.
 * Returns the parsed content or null.
 */
export function checkPanicFile(projectRoot: string): GuardianPanicContent | null {
    const panicPath = join(projectRoot, PANIC_FILE);
    if (!existsSync(panicPath)) return null;

    try {
        const raw = readFileSync(panicPath, "utf-8");
        return JSON.parse(raw) as GuardianPanicContent;
    } catch {
        return {
            timestamp: new Date().toISOString(),
            reason: "Panic file exists but could not be parsed",
            failures: [],
            guardian_manifest_hash: "unknown",
            core_manifest_hash: "unknown",
        };
    }
}

/**
 * Acknowledge a panic file — rename to .guardian-panic.{timestamp}.ack
 * Never delete — keep for audit trail.
 */
export function acknowledgePanicFile(projectRoot: string): string | null {
    const panicPath = join(projectRoot, PANIC_FILE);
    if (!existsSync(panicPath)) return null;

    const timestamp = Date.now();
    const ackPath = join(projectRoot, `${PANIC_FILE}.${timestamp}.ack`);

    // Rename (move) the file
    const { renameSync } = require("node:fs");
    renameSync(panicPath, ackPath);

    return ackPath;
}

/**
 * Run guardian cross-verification and handle results.
 * Returns the verify result. If failures found, activates Dead Man Switch.
 */
export function runGuardianCrossVerification(
    manifestPath: string,
    projectRoot: string,
): GuardianVerifyResult {
    const result = guardianVerifyCore(manifestPath, projectRoot);

    if (!result.match) {
        activateDeadManSwitch(projectRoot, result);
    }

    return result;
}
