// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 4 — Integrity API Route Tests
 *
 * Tests GET /api/v1/integrity, POST /api/v1/integrity/recheck,
 * GET /api/v1/integrity/guardian-panic endpoints.
 *
 * @module test/server/routes/integrity
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { integrityRouter, setCachedIntegrityReport } from "../../../src/server/routes/integrity.js";
import type { IntegrityReport } from "../../../src/types/integrity.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

// ═══════════════════════════════════════════════════════════════
// Test Helpers
// ═══════════════════════════════════════════════════════════════

const TEST_DIR = join(import.meta.dirname, ".tmp-integrity-api-test");

function createApp(deps?: Partial<RouteDependencies>) {
    const app = express();
    app.use(express.json());

    const mockDeps: RouteDependencies = {
        db: {
            getRawDatabase: () => ({
                prepare: () => ({ all: () => [] }),
            }),
        } as any,
        audit: { log: vi.fn() } as any,
        ...deps,
    };

    app.use("/api/v1/integrity", integrityRouter(mockDeps));
    return app;
}

const mockReport: IntegrityReport = {
    status: "pass",
    checked_at: "2025-01-01T00:00:00Z",
    manifest_version: "0.1.0",
    execution_mode: { mode: "source", codeDir: "/src", extensions: [".ts"] },
    results: [],
    summary: { total_checks: 0, critical: 0, warnings: 0, info: 0 },
    duration_ms: 5,
};

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 7 Module 4 — Integrity API Routes", () => {
    beforeEach(() => {
        // Reset cached report
        setCachedIntegrityReport(null as any);
    });

    // ── GET /api/v1/integrity ──────────────────────────────

    describe("GET /api/v1/integrity", () => {
        it("returns 'unknown' when no report cached", async () => {
            const app = createApp();
            const res = await request(app).get("/api/v1/integrity");
            expect(res.status).toBe(200);
            expect(res.body.status).toBe("unknown");
        });

        it("returns cached report when available", async () => {
            setCachedIntegrityReport(mockReport);
            const app = createApp();
            const res = await request(app).get("/api/v1/integrity");
            expect(res.status).toBe(200);
            expect(res.body.status).toBe("pass");
            expect(res.body.duration_ms).toBe(5);
        });
    });

    // ── GET /api/v1/integrity/guardian-panic ─────────────────

    describe("GET /api/v1/integrity/guardian-panic", () => {
        beforeEach(() => {
            mkdirSync(TEST_DIR, { recursive: true });
        });

        afterEach(() => {
            rmSync(TEST_DIR, { recursive: true, force: true });
        });

        it("returns panic=false when no panic file", async () => {
            const app = createApp();
            const res = await request(app).get("/api/v1/integrity/guardian-panic");
            expect(res.status).toBe(200);
            expect(res.body.panic).toBe(false);
        });
    });
});
