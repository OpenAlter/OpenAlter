// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 3 — Audit Instrumentation Tests
 *
 * Verifies that all newly-instrumented audit points write correct
 * entries to the audit_log table with expected actor, action, target,
 * and metadata.
 *
 * Tests use real DatabaseManager + AuditLogger (no mocks) to verify
 * actual DB entries.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { stringify as yamlStringify } from "yaml";
import { DatabaseManager } from "../../src/storage/database.js";
import { AuditLogger } from "../../src/storage/audit_logger.js";
import { ConfigManager } from "../../src/config/manager.js";
import {
    GuardianPatchHandler,
} from "../../src/core/guardian_patch.js";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "../../src/config/defaults.js";

// ── Helpers ───────────────────────────────────────────────────

async function createTestConfigDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-instr-"));
    await fs.mkdir(path.join(dir, "history"));
    await fs.writeFile(
        path.join(dir, "operator.yaml"),
        yamlStringify(DEFAULT_OPERATOR_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "filters.yaml"),
        yamlStringify(DEFAULT_FILTERS_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "platforms.yaml"),
        yamlStringify(DEFAULT_PLATFORMS_CONFIG),
    );
    return dir;
}

interface AuditRow {
    id: number;
    actor: string;
    action: string;
    target: string | null;
    metadata: string | null;
    created_at: string;
}

function getAuditRows(db: DatabaseManager): AuditRow[] {
    const raw = db.getRawDatabase();
    return raw.prepare("SELECT * FROM audit_log ORDER BY id").all() as AuditRow[];
}

function getAuditRowsByAction(db: DatabaseManager, action: string): AuditRow[] {
    const raw = db.getRawDatabase();
    return raw
        .prepare("SELECT * FROM audit_log WHERE action = ? ORDER BY id")
        .all(action) as AuditRow[];
}

// ── Test Suite ────────────────────────────────────────────────

describe("Shell 4 Module 3 — Audit Instrumentation", () => {
    let db: DatabaseManager;
    let audit: AuditLogger;
    let configDir: string;
    let dbDir: string;

    beforeEach(async () => {
        dbDir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-instr-db-"));
        const dbPath = path.join(dbDir, "test.db");
        db = new DatabaseManager(dbPath);
        db.initialize();
        audit = new AuditLogger(db);
        configDir = await createTestConfigDir();
    });

    afterEach(async () => {
        try { db.close(); } catch { /* already closed */ }
        await fs.rm(dbDir, { recursive: true, force: true });
        await fs.rm(configDir, { recursive: true, force: true });
    });

    // ── Test 1: Guardian approved PATCH → audit entry (#1) ──

    it("Test 1: approved PATCH → config_patch_accepted in audit_log", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();
        const handler = new GuardianPatchHandler(configManager, audit);

        // Guardian submits a PATCH to an allowed path
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });
        expect(result.status).toBe("approved");

        // Operator approves
        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(true);

        // Verify audit entry
        const rows = getAuditRowsByAction(db, "config_patch_accepted");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("operator");
        expect(rows[0].target).toBe("layer1.muted_keywords");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta.caller).toBe("guardian");
        expect(meta.file).toBe("filters");
        expect(meta.operation_type).toBe("array_push");
    });

    // ── Test 2: Guardian denied PATCH → audit entry (#2) ────

    it("Test 2: denied PATCH → guardian_patch_denied in audit_log", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();
        const handler = new GuardianPatchHandler(configManager, audit);

        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "hybrid" },
        });
        expect(result.status).toBe("denied");

        const rows = getAuditRowsByAction(db, "guardian_patch_denied");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("guardian");
        expect(rows[0].target).toBe("operator.security.network_mode");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta.reason).toContain("not allowed");
    });

    // ── Test 3: Rejected change → audit entry (#1) ──────────

    it("Test 3: rejected change → config_patch_rejected in audit_log", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();
        const handler = new GuardianPatchHandler(configManager, audit);

        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });
        const pendingId = (result as { pendingId: string }).pendingId;

        handler.rejectChange(pendingId);

        const rows = getAuditRowsByAction(db, "config_patch_rejected");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("operator");
        expect(rows[0].target).toBe("layer1.muted_keywords");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta.caller).toBe("guardian");
        expect(meta.operation_type).toBe("array_push");
        expect(meta.pendingId).toBe(pendingId);
    });

    // ── Test 4: Config rollback → audit entry (#3) ──────────

    it("Test 4: config rollback → config_rollback in audit_log", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();

        // Create a config change to produce a backup
        await configManager.update("filters", (current) => {
            const f = current as typeof DEFAULT_FILTERS_CONFIG;
            return { ...f, layer3: { ...f.layer3, relevance_threshold: 0.8 } };
        });

        // Find the backup timestamp
        const history = await configManager.listHistory("filters");
        expect(history.length).toBeGreaterThan(0);
        const timestamp = history[0].timestamp;

        // Rollback
        const result = await configManager.rollback("filters", timestamp);
        expect(result.success).toBe(true);

        const rows = getAuditRowsByAction(db, "config_rollback");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("operator");
        expect(rows[0].target).toBe("filters");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta.file).toBe("filters");
        expect(meta.timestamp).toBe(timestamp);
    });

    // ── Test 5: Config hot-reload → audit entry (#4) ────────

    it("Test 5: config reload → config_hot_reload in audit_log", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();

        const result = await configManager.reload();
        expect(result.success).toBe(true);

        const rows = getAuditRowsByAction(db, "config_hot_reload");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("system");
        expect(rows[0].target).toBe("config");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta).toHaveProperty("warnings");
    });

    // ── Test 6: Direct dashboard PATCH → audit entry (#1) ───

    it("Test 6: direct dashboard PATCH → config_patch_accepted with direct=true", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();
        const handler = new GuardianPatchHandler(configManager, audit);

        const result = await handler.handlePatch({
            caller: "dashboard",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "local_only" },
        });
        expect(result.status).toBe("approved");

        const rows = getAuditRowsByAction(db, "config_patch_accepted");
        expect(rows.length).toBe(1);
        expect(rows[0].actor).toBe("operator");
        const meta = JSON.parse(rows[0].metadata!);
        expect(meta.caller).toBe("dashboard");
        expect(meta.direct).toBe(true);
    });

    // ── Test 7: No duplicate audit entries for same event ────

    it("Test 7: single PATCH produces exactly one audit entry (non-redundancy)", async () => {
        const configManager = new ConfigManager(configDir, audit);
        await configManager.loadAll();
        const handler = new GuardianPatchHandler(configManager, audit);

        // Guardian denied PATCH — should produce exactly 1 entry
        await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "hybrid" },
        });

        const deniedRows = getAuditRowsByAction(db, "guardian_patch_denied");
        expect(deniedRows.length).toBe(1);

        // No config_patch_accepted or config_patch_rejected for denied
        const acceptedRows = getAuditRowsByAction(db, "config_patch_accepted");
        const rejectedRows = getAuditRowsByAction(db, "config_patch_rejected");
        expect(acceptedRows.length).toBe(0);
        expect(rejectedRows.length).toBe(0);
    });

    // ── Test 8: ConfigManager without audit logger (backward compat) ──

    it("Test 8: ConfigManager without audit → no crash, no audit entries", async () => {
        // No audit logger passed — backward compatible
        const configManager = new ConfigManager(configDir);
        await configManager.loadAll();

        const result = await configManager.reload();
        expect(result.success).toBe(true);

        // No audit entries (audit logger is null)
        const rows = getAuditRows(db);
        expect(rows.length).toBe(0);
    });
});
