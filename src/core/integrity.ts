// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 1 — Integrity Checker
 *
 * Pure-function integrity verification module. Takes a manifest + filesystem
 * state → produces an IntegrityReport. No side effects (no logging, no exit).
 *
 * Sub-checks:
 * 1. detectExecutionMode() — source (tsx) vs compiled (node dist/)
 * 2. checkSourceIntegrity() — hash-check all source/compiled files
 * 3. checkGuardianIntegrity() — hash-check guardian/ files
 * 4. checkLockfileIntegrity() — pnpm-lock.yaml hash
 * 5. checkConfigIntegrity() — config file existence check
 * 6. checkDatabaseSchema() — tables + triggers exist + schema hash
 * 7. checkRootOfTrust() — warn if generator tool exists in production
 * 8. runIntegrityChecks() — orchestrate all, return IntegrityReport
 *
 * @module core/integrity
 */

import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname } from "node:path";
import type {
    IntegrityManifest,
    FileEntry,
    IntegrityCheckResult,
    IntegrityReport,
    ExecutionMode,
    IntegrityStatus,
} from "../types/integrity.js";

// ═══════════════════════════════════════════════════════════════
// Utilities
// ═══════════════════════════════════════════════════════════════

/** Compute SHA-256 of a file's raw bytes. */
function hashFile(filePath: string): string {
    const content = readFileSync(filePath);
    return createHash("sha256").update(content).digest("hex");
}

/** Recursively walk a directory for files with given extensions. */
function walkDir(
    dir: string,
    extensions: string[],
    excludePatterns: string[],
): string[] {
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
// Sub-checks (all pure, individually testable)
// ═══════════════════════════════════════════════════════════════

/**
 * Detect whether running from source (tsx) or compiled (node dist/).
 * Checks if the current file is .ts (source) or .js (compiled).
 */
export function detectExecutionMode(projectRoot: string): ExecutionMode {
    // Check if src/ directory has .ts files (we're running from source)
    const srcDir = join(projectRoot, "src");
    const distDir = join(projectRoot, "dist");

    // If the calling code is a .ts file, we're in source mode
    // We detect by checking if we can find our own .ts source
    const selfTs = join(srcDir, "core", "integrity.ts");
    if (existsSync(selfTs)) {
        return {
            mode: "source",
            codeDir: srcDir,
            extensions: [".ts"],
        };
    }

    if (existsSync(distDir)) {
        return {
            mode: "compiled",
            codeDir: distDir,
            extensions: [".js"],
        };
    }

    // Default to source
    return {
        mode: "source",
        codeDir: srcDir,
        extensions: [".ts"],
    };
}

/**
 * Check integrity of source/compiled files against manifest.
 * Returns CRITICAL on modified or missing files, WARNING on new files.
 */
export async function checkSourceIntegrity(
    manifest: IntegrityManifest,
    execMode: ExecutionMode,
    projectRoot: string,
): Promise<IntegrityCheckResult[]> {
    const results: IntegrityCheckResult[] = [];
    const sectionKey = execMode.mode === "source" ? "source" : "compiled";
    const manifestSection = manifest.entries[sectionKey];

    if (!manifestSection) {
        results.push({
            check: "source_integrity",
            severity: "critical",
            reason: `Manifest missing '${sectionKey}' section for execution mode '${execMode.mode}'`,
        });
        return results;
    }

    const excludePatterns = execMode.mode === "source"
        ? [".test.ts", ".d.ts", ".map"]
        : [".map", ".d.ts"];

    // Hash all current files
    const currentFiles = walkDir(execMode.codeDir, execMode.extensions, excludePatterns);
    const currentMap = new Map<string, string>();

    await Promise.all(
        currentFiles.map(async (file) => {
            const relPath = relative(projectRoot, file);
            const hash = hashFile(file);
            currentMap.set(relPath, hash);
        }),
    );

    // Check manifest entries against current files
    for (const [relPath, entry] of Object.entries(manifestSection)) {
        const currentHash = currentMap.get(relPath);

        if (currentHash === undefined) {
            results.push({
                check: "source_integrity",
                path: relPath,
                severity: "critical",
                reason: "File missing from disk",
                expected: entry.sha256,
            });
        } else if (currentHash !== entry.sha256) {
            results.push({
                check: "source_integrity",
                path: relPath,
                severity: "critical",
                reason: "File hash mismatch",
                expected: entry.sha256,
                actual: currentHash,
            });
        }
    }

    // Check for new files not in manifest
    for (const [relPath] of currentMap) {
        if (!(relPath in manifestSection)) {
            results.push({
                check: "source_integrity",
                path: relPath,
                severity: "warning",
                reason: "File on disk not in manifest (new/untracked)",
            });
        }
    }

    return results;
}

/**
 * Check integrity of guardian/ directory files.
 * Skips silently if no guardian section in manifest or no guardian/ dir.
 */
export async function checkGuardianIntegrity(
    manifest: IntegrityManifest,
    projectRoot: string,
): Promise<IntegrityCheckResult[]> {
    const results: IntegrityCheckResult[] = [];
    const guardianDir = join(projectRoot, "guardian");

    if (!manifest.entries.guardian) {
        // No guardian section — skip silently (guardian may not exist)
        if (existsSync(guardianDir)) {
            results.push({
                check: "guardian_integrity",
                severity: "info",
                reason: "Guardian directory exists but no guardian section in manifest",
            });
        }
        return results;
    }

    if (!existsSync(guardianDir)) {
        results.push({
            check: "guardian_integrity",
            severity: "critical",
            reason: "Guardian directory missing but manifest has guardian section",
        });
        return results;
    }

    // Same logic as source integrity
    const currentFiles = walkDir(guardianDir, [".ts"], [".test.ts", ".d.ts", ".map"]);
    const currentMap = new Map<string, string>();

    for (const file of currentFiles) {
        const relPath = relative(projectRoot, file);
        currentMap.set(relPath, hashFile(file));
    }

    for (const [relPath, entry] of Object.entries(manifest.entries.guardian)) {
        const currentHash = currentMap.get(relPath);
        if (currentHash === undefined) {
            results.push({
                check: "guardian_integrity",
                path: relPath,
                severity: "critical",
                reason: "Guardian file missing from disk",
                expected: entry.sha256,
            });
        } else if (currentHash !== entry.sha256) {
            results.push({
                check: "guardian_integrity",
                path: relPath,
                severity: "critical",
                reason: "Guardian file hash mismatch",
                expected: entry.sha256,
                actual: currentHash,
            });
        }
    }

    return results;
}

/**
 * Check lockfile hash against manifest.
 * Missing lockfile = CRITICAL. Mismatch = WARNING (dependency drift).
 */
export function checkLockfileIntegrity(
    manifest: IntegrityManifest,
    projectRoot: string,
): IntegrityCheckResult[] {
    const results: IntegrityCheckResult[] = [];
    const lockfileEntry = manifest.entries.dependencies["pnpm-lock.yaml"];

    if (!lockfileEntry) {
        results.push({
            check: "lockfile_integrity",
            severity: "info",
            reason: "No lockfile entry in manifest",
        });
        return results;
    }

    const lockfilePath = join(projectRoot, "pnpm-lock.yaml");

    if (!existsSync(lockfilePath)) {
        results.push({
            check: "lockfile_integrity",
            path: "pnpm-lock.yaml",
            severity: "critical",
            reason: "Lockfile missing from disk",
            expected: lockfileEntry.sha256,
        });
        return results;
    }

    const currentHash = hashFile(lockfilePath);
    if (currentHash !== lockfileEntry.sha256) {
        results.push({
            check: "lockfile_integrity",
            path: "pnpm-lock.yaml",
            severity: "warning",
            reason: "Lockfile hash mismatch (dependency drift)",
            expected: lockfileEntry.sha256,
            actual: currentHash,
        });
    }

    return results;
}

/**
 * Check config integrity — simplified: verify config files exist.
 * No config history directory exists, so we do an existence check only.
 */
export function checkConfigIntegrity(
    configDir: string,
): IntegrityCheckResult[] {
    const results: IntegrityCheckResult[] = [];

    if (!existsSync(configDir)) {
        results.push({
            check: "config_integrity",
            severity: "info",
            reason: "Config directory not found — using defaults",
        });
        return results;
    }

    // Check that expected config files exist
    const expectedConfigs = ["operator.yaml", "filters.yaml"];
    for (const configName of expectedConfigs) {
        const configPath = join(configDir, configName);
        if (!existsSync(configPath)) {
            results.push({
                check: "config_integrity",
                path: configName,
                severity: "info",
                reason: `Config file ${configName} not found — will use defaults`,
            });
        }
    }

    return results;
}

/**
 * Check database schema: expected tables and triggers exist, schema hash matches.
 * Uses a raw better-sqlite3 Database instance.
 */
export function checkDatabaseSchema(
    db: { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } },
    manifest: IntegrityManifest,
): IntegrityCheckResult[] {
    const results: IntegrityCheckResult[] = [];
    const schemaInfo = manifest.entries.db_schema;

    // Check expected tables exist
    const tablesResult = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>;
    const existingTables = new Set(tablesResult.map((r) => r.name));

    for (const expectedTable of schemaInfo.expected_tables) {
        if (!existingTables.has(expectedTable)) {
            results.push({
                check: "db_schema",
                path: expectedTable,
                severity: "critical",
                reason: `Expected table '${expectedTable}' missing from database`,
            });
        }
    }

    // Check for unexpected tables
    for (const table of existingTables) {
        if (!schemaInfo.expected_tables.includes(table)) {
            results.push({
                check: "db_schema",
                path: table,
                severity: "warning",
                reason: `Unexpected table '${table}' found in database`,
            });
        }
    }

    // Check expected triggers
    const triggersResult = db
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
        .all() as Array<{ name: string }>;
    const existingTriggers = new Set(triggersResult.map((r) => r.name));

    for (const expectedTrigger of schemaInfo.expected_triggers) {
        if (!existingTriggers.has(expectedTrigger)) {
            results.push({
                check: "db_schema",
                path: expectedTrigger,
                severity: "critical",
                reason: `Expected trigger '${expectedTrigger}' missing from database`,
            });
        }
    }

    // Check schema hash
    const currentSchemaString = [
        ...schemaInfo.expected_tables.filter((t) => existingTables.has(t)).sort().map((t) => `TABLE:${t}`),
        ...schemaInfo.expected_triggers.filter((t) => existingTriggers.has(t)).sort().map((t) => `TRIGGER:${t}`),
    ].join("\n");
    const currentHash = createHash("sha256").update(currentSchemaString).digest("hex");

    if (currentHash !== schemaInfo.schema_hash) {
        results.push({
            check: "db_schema",
            severity: "warning",
            reason: "Schema hash mismatch — tables or triggers changed",
            expected: schemaInfo.schema_hash,
            actual: currentHash,
        });
    }

    return results;
}

/**
 * Check root of trust — warn if the generator tool exists in a compiled deployment.
 */
export function checkRootOfTrust(
    projectRoot: string,
    execMode: ExecutionMode,
): IntegrityCheckResult[] {
    const results: IntegrityCheckResult[] = [];

    if (execMode.mode === "compiled") {
        const generatorPath = join(projectRoot, "tools", "generate-integrity.ts");
        if (existsSync(generatorPath)) {
            results.push({
                check: "root_of_trust",
                path: "tools/generate-integrity.ts",
                severity: "warning",
                reason: "Manifest generator tool exists in production deployment — should be removed after generating manifest",
            });
        }
    }

    return results;
}

// ═══════════════════════════════════════════════════════════════
// Main orchestrator
// ═══════════════════════════════════════════════════════════════

export interface IntegrityCheckOptions {
    projectRoot: string;
    db?: { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } };
    configDir?: string;
}

/**
 * Run all integrity checks and return an aggregated report.
 * Pure function: manifest + filesystem + DB state → IntegrityReport.
 */
export async function runIntegrityChecks(
    manifestPath: string,
    options: IntegrityCheckOptions,
): Promise<IntegrityReport> {
    const start = performance.now();
    const { projectRoot, db, configDir } = options;

    const execMode = detectExecutionMode(projectRoot);
    const allResults: IntegrityCheckResult[] = [];

    // Check if manifest exists
    if (!existsSync(manifestPath)) {
        allResults.push({
            check: "manifest",
            severity: "info",
            reason: "No integrity.json found — development mode (skipping checks)",
        });

        return buildReport(allResults, execMode, null, start);
    }

    // Load manifest
    let manifest: IntegrityManifest;
    try {
        const raw = readFileSync(manifestPath, "utf-8");
        manifest = JSON.parse(raw) as IntegrityManifest;
    } catch (err) {
        allResults.push({
            check: "manifest",
            severity: "critical",
            reason: `Failed to parse integrity.json: ${(err as Error).message}`,
        });
        return buildReport(allResults, execMode, null, start);
    }

    // Run all sub-checks in parallel where possible
    const [sourceResults, guardianResults] = await Promise.all([
        checkSourceIntegrity(manifest, execMode, projectRoot),
        checkGuardianIntegrity(manifest, projectRoot),
    ]);

    allResults.push(...sourceResults);
    allResults.push(...guardianResults);
    allResults.push(...checkLockfileIntegrity(manifest, projectRoot));

    if (configDir) {
        allResults.push(...checkConfigIntegrity(configDir));
    }

    if (db) {
        allResults.push(...checkDatabaseSchema(db, manifest));
    }

    allResults.push(...checkRootOfTrust(projectRoot, execMode));

    return buildReport(allResults, execMode, manifest.version, start);
}

/** Build the final IntegrityReport from results. */
function buildReport(
    results: IntegrityCheckResult[],
    execMode: ExecutionMode,
    manifestVersion: string | null,
    startTime: number,
): IntegrityReport {
    const critical = results.filter((r) => r.severity === "critical").length;
    const warnings = results.filter((r) => r.severity === "warning").length;
    const info = results.filter((r) => r.severity === "info").length;

    let status: IntegrityStatus = "pass";
    if (critical > 0) status = "fail";
    else if (warnings > 0) status = "warn";

    return {
        status,
        checked_at: new Date().toISOString(),
        manifest_version: manifestVersion,
        execution_mode: execMode,
        results,
        summary: {
            total_checks: results.length,
            critical,
            warnings,
            info,
        },
        duration_ms: Math.round(performance.now() - startTime),
    };
}
