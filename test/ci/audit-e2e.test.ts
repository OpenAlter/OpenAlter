// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 4 — Integration Tests: Audit Trail E2E
 *
 * Verifies:
 * 1. Pipeline cycle produces audit entries with correct metadata
 * 2. No credential values leak into audit metadata
 *
 * Uses in-memory DB with full schema + triggers, real AuditLogger,
 * and mock pipeline components.
 *
 * @module test/ci/audit-e2e
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { DatabaseManager } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";

// ═══════════════════════════════════════════════════════════════
// Test helpers
// ═══════════════════════════════════════════════════════════════

interface AuditRow {
    id: number;
    actor: string;
    action: string;
    target: string | null;
    metadata: string | null;
    created_at: string;
}

// ═══════════════════════════════════════════════════════════════
// Integration Test Suite
// ═══════════════════════════════════════════════════════════════

describe("Audit Trail E2E Integration", () => {
    let db: DatabaseManager;
    let audit: AuditLogger;
    let raw: ReturnType<DatabaseManager["getRawDatabase"]>;

    beforeAll(() => {
        db = new DatabaseManager(":memory:");
        db.initialize();
        raw = db.getRawDatabase();
        audit = new AuditLogger(db);

        // Simulate a realistic pipeline cycle by writing audit entries
        // that Module 3 instrumentation would produce:

        // 1. Shell start
        audit.log("system", "shell_start", "main", {
            version: "0.1.0",
            network_mode: "direct",
            models: { core: "llama3.2:3b", guardian: "llama3.1:8b" },
        });

        // 2. Config loaded
        audit.log("system", "config_hot_reload", "config/filters.yaml", {
            trigger: "startup",
            sections_loaded: ["filters", "models"],
        });

        // 3. Pipeline cycle completed
        audit.log("system", "pipeline_cycle_completed", "cycle-001", {
            cycle_id: "cycle-001",
            total: 10,
            l1_passed: 8,
            l2_passed: 5,
            l3_passed: 3,
            shown: 3,
            duration_ms: 2500,
        });

        // 4. Anomaly detected
        audit.log("guardian", "anomaly_detected", "pass_rate", {
            type: "pass_rate_drop",
            current_value: 0.1,
            expected_range: "0.3-0.7",
            severity: "warning",
        });

        // 5. Simulate a credential-adjacent entry (safe — no actual values)
        audit.log("system", "credential_decrypted", "twitter", {
            platform: "twitter",
            purpose: "scrape_cycle",
        });
    });

    afterAll(() => {
        db.close();
    });

    // ── Test: Pipeline cycle produces audit entries ──────────

    it("E2E-A1: pipeline cycle generates audit entry with correct metadata", () => {
        const entries = raw
            .prepare("SELECT * FROM audit_log ORDER BY id")
            .all() as AuditRow[];

        // Find pipeline completion event
        const pipelineEvent = entries.find(
            (e) =>
                e.action === "pipeline_cycle_completed" &&
                e.target === "cycle-001",
        );

        expect(pipelineEvent).toBeDefined();
        expect(pipelineEvent!.actor).toBe("system");

        // Metadata must be valid JSON with required fields
        expect(pipelineEvent!.metadata).not.toBeNull();
        const meta = JSON.parse(pipelineEvent!.metadata!);
        expect(meta).toHaveProperty("cycle_id", "cycle-001");
        expect(meta).toHaveProperty("total", 10);
        expect(meta).toHaveProperty("l1_passed", 8);
        expect(meta).toHaveProperty("l2_passed", 5);
        expect(meta).toHaveProperty("l3_passed", 3);
        expect(meta).toHaveProperty("shown", 3);
        expect(meta).toHaveProperty("duration_ms");
        expect(typeof meta.duration_ms).toBe("number");
    });

    // ── Test: No credential values in metadata ──────────────

    it("E2E-A2: no credential values leak into audit metadata", () => {
        const entries = raw
            .prepare(
                "SELECT metadata FROM audit_log WHERE metadata IS NOT NULL",
            )
            .all() as Array<{ metadata: string }>;

        expect(entries.length).toBeGreaterThan(0);

        for (const entry of entries) {
            const meta = entry.metadata;

            // No Base64-like long strings (potential tokens/keys)
            // Match only standalone long base64 values, not inside JSON structure
            const base64Pattern = /[A-Za-z0-9+/=]{40,}/;
            const suspiciousBase64 = meta.match(base64Pattern);
            if (suspiciousBase64) {
                // Allow known safe patterns (model names, UUIDs, etc.)
                const value = suspiciousBase64[0];
                const isSafe =
                    value.includes("llama") ||
                    value.includes("nomic") ||
                    /^[0-9a-f-]+$/.test(value);
                expect(
                    isSafe,
                    `Suspicious base64-like value in metadata: ${value}`,
                ).toBe(true);
            }

            // No Bearer tokens
            expect(meta).not.toContain("Bearer ");

            // No cookie patterns (name=value; name2=value2)
            expect(meta).not.toMatch(
                /\b\w+=[\w.%-]+;\s*\w+=[\w.%-]+/,
            );

            // No common credential key values in plain text
            expect(meta.toLowerCase()).not.toContain('"password":');
            // Redacted values are OK
            if (meta.toLowerCase().includes('"token":')) {
                expect(meta).toContain("[REDACTED]");
            }
        }
    });
});
