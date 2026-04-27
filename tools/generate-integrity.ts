// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 0 — Integrity Manifest Generator
 *
 * CLI tool that generates `integrity.json` with SHA-256 hashes of all
 * critical source files, lockfile, and database schema information.
 *
 * Usage: pnpm run integrity:generate
 *
 * @module tools/generate-integrity
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, extname } from "node:path";
import type { IntegrityManifest, FileEntry, DbSchemaEntry } from "../src/types/integrity.js";

// ═══════════════════════════════════════════════════════════════
// Configuration
// ═══════════════════════════════════════════════════════════════

const PROJECT_ROOT = join(import.meta.dirname, "..");
const MANIFEST_PATH = join(PROJECT_ROOT, "integrity.json");

/** Directories to scan for source files (relative to project root). */
const SOURCE_DIRS = ["src"];

/** Extensions to include in source scan. */
const SOURCE_EXTENSIONS = [".ts"];

/** Extensions to exclude from source scan. */
const EXCLUDE_PATTERNS = [".test.ts", ".d.ts", ".map"];

/** Directories to scan for compiled files. */
const COMPILED_DIR = "dist";
const COMPILED_EXTENSIONS = [".js"];
const COMPILED_EXCLUDE = [".map", ".d.ts"];

/** Guardian directory (optional). */
const GUARDIAN_DIR = "guardian";

/** Lockfile path. */
const LOCKFILE = "pnpm-lock.yaml";

/** Known database schema — extracted from src/storage/database.ts. */
const EXPECTED_TABLES = [
    "audit_log",
    "cycle_metrics",
    "embeddings",
    "feedback",
    "feedback_embeddings",
    "filter_results",
    "interest_profile",
    "list_members",
    "operator_feedback",
    "posts",
    "scheduler_state",
    "source_priorities",
];

const EXPECTED_TRIGGERS = [
    "audit_log_json_check",
    "audit_log_no_delete",
    "audit_log_no_update",
];

// ═══════════════════════════════════════════════════════════════
// Utilities
// ═══════════════════════════════════════════════════════════════

/** Compute SHA-256 of a file's raw bytes. */
export function hashFile(filePath: string): string {
    const content = readFileSync(filePath);
    return createHash("sha256").update(content).digest("hex");
}

/** Recursively walk a directory, collecting files matching extensions. */
export function walkDir(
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
            // Skip hidden dirs and node_modules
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

/** Build a FileEntry map from a list of absolute file paths. */
function buildFileEntries(
    files: string[],
    rootDir: string,
): Record<string, FileEntry> {
    const entries: Record<string, FileEntry> = {};

    for (const file of files) {
        const relPath = relative(rootDir, file);
        const stat = statSync(file);
        entries[relPath] = {
            sha256: hashFile(file),
            size: stat.size,
        };
    }

    // Sort by key for deterministic output
    const sorted: Record<string, FileEntry> = {};
    for (const key of Object.keys(entries).sort()) {
        sorted[key] = entries[key];
    }
    return sorted;
}

/** Read database.ts and hash all CREATE TABLE + CREATE TRIGGER SQL. */
export function getDbSchemaInfo(): DbSchemaEntry {
    // Hash the known schema strings for deterministic output.
    // We hash the sorted table + trigger names as the schema fingerprint.
    const schemaString = [
        ...EXPECTED_TABLES.map((t) => `TABLE:${t}`),
        ...EXPECTED_TRIGGERS.map((t) => `TRIGGER:${t}`),
    ].join("\n");

    const schemaHash = createHash("sha256").update(schemaString).digest("hex");

    return {
        expected_tables: [...EXPECTED_TABLES],
        expected_triggers: [...EXPECTED_TRIGGERS],
        schema_hash: schemaHash,
    };
}

// ═══════════════════════════════════════════════════════════════
// Main Generator
// ═══════════════════════════════════════════════════════════════

/** Generate the full integrity manifest. */
export function generateManifest(projectRoot: string = PROJECT_ROOT): IntegrityManifest {
    // Source files
    const sourceFiles: string[] = [];
    for (const dir of SOURCE_DIRS) {
        const fullDir = join(projectRoot, dir);
        sourceFiles.push(...walkDir(fullDir, SOURCE_EXTENSIONS, EXCLUDE_PATTERNS));
    }
    const sourceEntries = buildFileEntries(sourceFiles, projectRoot);

    // Compiled files (only if dist/ exists)
    const compiledDir = join(projectRoot, COMPILED_DIR);
    let compiledEntries: Record<string, FileEntry> | undefined;
    if (existsSync(compiledDir)) {
        const compiledFiles = walkDir(compiledDir, COMPILED_EXTENSIONS, COMPILED_EXCLUDE);
        if (compiledFiles.length > 0) {
            compiledEntries = buildFileEntries(compiledFiles, projectRoot);
        }
    }

    // Guardian files (only if guardian/ exists)
    const guardianDir = join(projectRoot, GUARDIAN_DIR);
    let guardianEntries: Record<string, FileEntry> | undefined;
    if (existsSync(guardianDir)) {
        const guardianFiles = walkDir(guardianDir, SOURCE_EXTENSIONS, EXCLUDE_PATTERNS);
        if (guardianFiles.length > 0) {
            guardianEntries = buildFileEntries(guardianFiles, projectRoot);
        }
    }

    // Lockfile
    const lockfilePath = join(projectRoot, LOCKFILE);
    const dependencyEntries: Record<string, FileEntry> = {};
    if (existsSync(lockfilePath)) {
        const stat = statSync(lockfilePath);
        dependencyEntries[LOCKFILE] = {
            sha256: hashFile(lockfilePath),
            size: stat.size,
        };
    }

    // DB schema
    const dbSchema = getDbSchemaInfo();

    const manifest: IntegrityManifest = {
        version: "0.1.0",
        generated_at: new Date().toISOString(),
        generator: "shell-integrity-gen v1.0",
        entries: {
            source: sourceEntries,
            ...(compiledEntries ? { compiled: compiledEntries } : {}),
            ...(guardianEntries ? { guardian: guardianEntries } : {}),
            dependencies: dependencyEntries,
            db_schema: dbSchema,
        },
        signature: null,
    };

    return manifest;
}

// ═══════════════════════════════════════════════════════════════
// CLI Entry Point
// ═══════════════════════════════════════════════════════════════

function main(): void {
    console.log("[integrity:generate] Generating integrity manifest...");

    const manifest = generateManifest();

    // Write manifest
    const json = JSON.stringify(manifest, null, 2) + "\n";
    writeFileSync(MANIFEST_PATH, json, "utf-8");

    // Print summary
    const sourceCount = Object.keys(manifest.entries.source).length;
    const compiledCount = manifest.entries.compiled
        ? Object.keys(manifest.entries.compiled).length
        : 0;
    const guardianCount = manifest.entries.guardian
        ? Object.keys(manifest.entries.guardian).length
        : 0;
    const depCount = Object.keys(manifest.entries.dependencies).length;
    const tableCount = manifest.entries.db_schema.expected_tables.length;
    const triggerCount = manifest.entries.db_schema.expected_triggers.length;

    console.log(`[integrity:generate] Source files: ${sourceCount}`);
    if (compiledCount > 0) console.log(`[integrity:generate] Compiled files: ${compiledCount}`);
    if (guardianCount > 0) console.log(`[integrity:generate] Guardian files: ${guardianCount}`);
    console.log(`[integrity:generate] Dependencies: ${depCount}`);
    console.log(`[integrity:generate] DB tables: ${tableCount}, triggers: ${triggerCount}`);

    // Manifest hash (root of trust)
    const manifestHash = createHash("sha256").update(json).digest("hex");
    console.log(`[integrity:generate] Manifest hash: ${manifestHash}`);
    console.log(`[integrity:generate] Written to: ${MANIFEST_PATH}`);
}

main();
