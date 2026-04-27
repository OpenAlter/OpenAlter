// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 4 — Source Priority Tests
 *
 * Tests for resolveSourcePriority(), applySourceBoost(),
 * and L1 filter never_filter bypass.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../src/storage/database.js";
import { resolveSourcePriority, applySourceBoost } from "../../src/pipeline/source_priority.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-src-prio-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function makeDb(): { db: DatabaseManager; dir: string } {
    const dir = makeTmpDir();
    const db = new DatabaseManager(join(dir, "test.db"));
    db.initialize();
    return { db, dir };
}

describe("Module 4 — Source Priority", () => {
    let db: DatabaseManager;
    let testDir: string;

    beforeEach(() => {
        const result = makeDb();
        db = result.db;
        testDir = result.dir;
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── resolveSourcePriority ──

    it("#1: returns default medium priority when no source match", () => {
        const result = resolveSourcePriority("twitter", "unknown_user", db);
        expect(result.priority).toBe("medium");
        expect(result.boost).toBe(0.0);
        expect(result.source).toBe("default");
    });

    it("#2: matches direct account priority", () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "account", "vip_user", "high", 0.2, "VIP User");

        const result = resolveSourcePriority("twitter", "VIP_User", db);
        expect(result.priority).toBe("high");
        expect(result.boost).toBe(0.2);
        expect(result.source).toBe("account");
        expect(result.source_name).toBe("VIP User");
    });

    it("#3: matches list membership when no direct account", () => {
        const raw = db.getRawDatabase();
        // Create a list source priority
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "list", "tech-leaders", "high", 0.15, "Tech Leaders");
        // Add member to list
        raw.prepare(
            "INSERT INTO list_members (platform, list_id, member_handle) VALUES (?, ?, ?)"
        ).run("twitter", "tech-leaders", "member_user");

        const result = resolveSourcePriority("twitter", "Member_User", db);
        expect(result.priority).toBe("high");
        expect(result.boost).toBe(0.15);
        expect(result.source).toBe("list");
    });

    it("#4: direct account takes precedence over list membership", () => {
        const raw = db.getRawDatabase();
        // Direct account: low priority
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "account", "dual_user", "low", 0.0, null);
        // List: high priority
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "list", "vip-list", "high", 0.3, "VIPs");
        raw.prepare(
            "INSERT INTO list_members (platform, list_id, member_handle) VALUES (?, ?, ?)"
        ).run("twitter", "vip-list", "dual_user");

        const result = resolveSourcePriority("twitter", "dual_user", db);
        // Account match wins (checked first)
        expect(result.source).toBe("account");
        expect(result.priority).toBe("low");
    });

    it("#5: never_filter priority resolves correctly", () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "account", "always_show", "never_filter", 0.0, "Always Show");

        const result = resolveSourcePriority("twitter", "always_show", db);
        expect(result.priority).toBe("never_filter");
    });

    it("#6: case-insensitive handle matching", () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "account", "mixedcase", "high", 0.1, null);

        const result = resolveSourcePriority("twitter", "MixedCase", db);
        expect(result.priority).toBe("high");
    });

    it("#7: platform isolation — different platform returns default", () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name) VALUES (?, ?, ?, ?, ?, ?)"
        ).run("twitter", "account", "user1", "high", 0.2, null);

        const result = resolveSourcePriority("bluesky", "user1", db);
        expect(result.priority).toBe("medium");
        expect(result.source).toBe("default");
    });

    // ── applySourceBoost ──

    it("#8: applySourceBoost adds boost to relevance", () => {
        expect(applySourceBoost(0.5, 0.2)).toBeCloseTo(0.7, 5);
    });

    it("#9: applySourceBoost caps at 1.0", () => {
        expect(applySourceBoost(0.9, 0.3)).toBe(1.0);
    });

    it("#10: applySourceBoost with zero boost = unchanged", () => {
        expect(applySourceBoost(0.6, 0.0)).toBeCloseTo(0.6, 5);
    });
});
