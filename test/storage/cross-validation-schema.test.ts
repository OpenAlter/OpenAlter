// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 0 — Cross-Validation Schema Tests (6 tests)
 *
 * Verifies new Shell 9 tables: cross_validation_results, dissenting_views.
 * Verifies ALTER TABLE filter_results (4 new columns).
 * Verifies config schema extensions.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import {
    OperatorConfigSchema,
    FiltersConfigSchema,
    Layer3ConfigSchema,
    PerformanceConfigSchema,
} from "../../src/config/schemas.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell9-schema-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDbManager(dir?: string): { db: DatabaseManager; dir: string } {
    const d = dir ?? makeTmpDir();
    const dbPath = join(d, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return { db, dir: d };
}

function samplePost(id: string): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content", lang: "en" },
        media: undefined,
        metrics: { likes: 10, reposts: 2, replies: 1 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
    };
}

describe("Shell 9 Module 0 — Cross-Validation Schema Tests", () => {
    let db: DatabaseManager;
    let testDir: string;

    beforeEach(() => {
        const result = makeDbManager();
        db = result.db;
        testDir = result.dir;
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── Test 1: cross_validation_results INSERT + FK ──

    it("#1: cross_validation_results INSERT with FK on posts", () => {
        db.insertPost(samplePost("cv-post-1"));

        const raw = db.getRawDatabase();
        const stmt = raw.prepare(`
            INSERT INTO cross_validation_results
            (post_id, primary_model, primary_score, validator_model, validator_score, agreement, disagreement_delta)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run("cv-post-1", "llama3.1:8b", 0.75, "phi3:mini", 0.65, 1, 0.1);

        const row = raw.prepare(
            "SELECT * FROM cross_validation_results WHERE post_id = ?"
        ).get("cv-post-1") as Record<string, unknown>;

        expect(row).toBeDefined();
        expect(row.primary_model).toBe("llama3.1:8b");
        expect(row.primary_score).toBeCloseTo(0.75);
        expect(row.validator_model).toBe("phi3:mini");
        expect(row.validator_score).toBeCloseTo(0.65);
        expect(row.agreement).toBe(1);
        expect(row.disagreement_delta).toBeCloseTo(0.1);

        // FK violation — non-existent post should fail
        expect(() =>
            stmt.run("nonexistent", "llama3.1:8b", 0.5, "phi3:mini", 0.5, 1, 0.0)
        ).toThrow();
    });

    // ── Test 2: dissenting_views INSERT + JSON checks column ──

    it("#2: dissenting_views INSERT with JSON checks column", () => {
        db.insertPost(samplePost("dv-post-1"));

        const raw = db.getRawDatabase();
        const checks = JSON.stringify([
            { id: "CAUSALITY", name: "Correlation vs. causation", applicable: true, finding: "Confuses correlation" },
            { id: "SOURCES", name: "Missing sources", applicable: false, finding: null },
        ]);

        raw.prepare(`
            INSERT INTO dissenting_views
            (post_id, has_alternative, checks, applicable_count, alternative_interpretation,
             confidence, generated_by_model, trigger_reason)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run("dv-post-1", 1, checks, 1, "Alternative reading", 0.7, "phi3:mini", "disagreement");

        const row = raw.prepare(
            "SELECT * FROM dissenting_views WHERE post_id = ?"
        ).get("dv-post-1") as Record<string, unknown>;

        expect(row).toBeDefined();
        expect(row.has_alternative).toBe(1);
        expect(row.applicable_count).toBe(1);

        const parsedChecks = JSON.parse(row.checks as string);
        expect(parsedChecks).toHaveLength(2);
        expect(parsedChecks[0].id).toBe("CAUSALITY");

        // Invalid JSON in checks column should fail (CHECK constraint)
        expect(() =>
            raw.prepare(`
                INSERT INTO dissenting_views
                (post_id, has_alternative, checks, applicable_count, generated_by_model, trigger_reason)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run("dv-post-1", 0, "not-json{{{", 0, "phi3:mini", "test")
        ).toThrow();
    });

    // ── Test 3: ALTER TABLE filter_results columns exist ──

    it("#3: filter_results has 4 new Shell 9 columns", () => {
        const raw = db.getRawDatabase();
        const columns = raw.pragma("table_info(filter_results)") as Array<{ name: string }>;
        const colNames = columns.map(c => c.name);

        expect(colNames).toContain("cross_validated");
        expect(colNames).toContain("validator_score");
        expect(colNames).toContain("disagreement_flag");
        expect(colNames).toContain("dissenting_view_id");
    });

    // ── Test 4: Config without validator_model → parses (null default) ──

    it("#4: OperatorConfig parses without l3_validator (defaults to null)", () => {
        const minimal = {
            security: { network_mode: "local_only" },
            models: { l2: "llama3.2:3b", l3: "llama3.1:8b", embedding: "nomic-embed-text" },
            dashboard: { port: 3847 },
        };

        const result = OperatorConfigSchema.parse(minimal);
        expect(result.models.l3_validator).toBeNull();
        expect(result.performance.cross_validation).toBe(false);
        expect(result.performance.llm_concurrency).toBe(1);
    });

    // ── Test 5: Config with cross_validation: false → parses correctly ──

    it("#5: FiltersConfig parses disagreement_threshold with default", () => {
        const minimal = {
            layer1: {},
            layer2: { categories: { filter_out: [], pass_through: [] } },
            layer3: {},
        };

        const result = FiltersConfigSchema.parse(minimal);
        expect(result.layer3.disagreement_threshold).toBe(0.3);

        // Custom threshold
        const custom = {
            layer1: {},
            layer2: { categories: { filter_out: [], pass_through: [] } },
            layer3: { disagreement_threshold: 0.15 },
        };
        const customResult = FiltersConfigSchema.parse(custom);
        expect(customResult.layer3.disagreement_threshold).toBeCloseTo(0.15);
    });

    // ── Test 6: Migration is idempotent (double init) ──

    it("#6: Shell 9 migration is idempotent (double initialize)", () => {
        // initialize() was already called in beforeEach; call again
        expect(() => db.initialize()).not.toThrow();

        // Tables still exist
        const raw = db.getRawDatabase();
        const tables = raw.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('cross_validation_results', 'dissenting_views') ORDER BY name"
        ).all() as Array<{ name: string }>;
        expect(tables).toHaveLength(2);
        expect(tables[0].name).toBe("cross_validation_results");
        expect(tables[1].name).toBe("dissenting_views");

        // ALTER TABLE columns still present
        const columns = raw.pragma("table_info(filter_results)") as Array<{ name: string }>;
        const colNames = columns.map(c => c.name);
        expect(colNames).toContain("cross_validated");
        expect(colNames).toContain("validator_score");
    });
});
