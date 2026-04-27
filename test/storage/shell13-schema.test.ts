// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 0 — Schema + Config Extension Tests
 *
 * Tests: 12 (comments table, outbound_queue, write_audit_log immutability,
 *        DB methods roundtrip, EngagementConfigSchema)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DatabaseManager } from "../../src/storage/database.js";
import { EngagementConfigSchema, OperatorConfigSchema } from "../../src/config/schemas.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ── Test helpers ──────────────────────────────────────────────

function createTestDb(): { db: DatabaseManager; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "shell13-schema-"));
    const dbPath = join(dir, "test.db");
    const db = new DatabaseManager(dbPath);
    db.initialize();
    return {
        db,
        cleanup: () => {
            db.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

function makeOutboundEntry(overrides?: Partial<{
    platform: string;
    target_post_id: string;
    target_comment_id: string | null;
    proposed_text: string;
    confidence: number | null;
    viewpoint_topic: string | null;
    filter_report: string | null;
}>) {
    return {
        platform: "twitter",
        target_post_id: "post_123",
        target_comment_id: null,
        proposed_text: "Great insight on this!",
        confidence: 0.85,
        viewpoint_topic: "AI safety",
        filter_report: JSON.stringify({ passed: true }),
        ...overrides,
    };
}

function makeComment(overrides?: Partial<{
    id: string;
    post_id: string;
    author_handle: string;
    author_display_name: string;
    author_verified: boolean;
    text: string;
    likes: number;
    created_at: string;
    is_reply_to: string | null;
    depth: number;
}>) {
    return {
        id: "comment_1",
        post_id: "post_123",
        author_handle: "@testuser",
        author_display_name: "Test User",
        author_verified: false,
        text: "This is a comment",
        likes: 5,
        created_at: "2026-03-30T10:00:00Z",
        is_reply_to: null,
        depth: 0,
        ...overrides,
    };
}

// ── Schema Tests ──────────────────────────────────────────────

describe("Shell 13: Schema", () => {
    let db: DatabaseManager;
    let cleanup: () => void;

    beforeEach(() => {
        const t = createTestDb();
        db = t.db;
        cleanup = t.cleanup;
    });

    afterEach(() => cleanup());

    // Test #1: comments table created with all columns
    it("comments table exists and accepts rows", () => {
        db.insertComment(makeComment());

        const rows = db.getRawDatabase().prepare(
            "SELECT * FROM comments WHERE id = ?"
        ).all("comment_1") as Array<Record<string, unknown>>;

        expect(rows).toHaveLength(1);
        expect(rows[0].post_id).toBe("post_123");
        expect(rows[0].author_handle).toBe("@testuser");
        expect(rows[0].author_verified).toBe(0);
        expect(rows[0].text).toBe("This is a comment");
        expect(rows[0].likes).toBe(5);
        expect(rows[0].depth).toBe(0);
        expect(rows[0].scraped_at).toBeTruthy();
    });

    // Test #2: outbound_queue status CHECK constraint rejects invalid values
    it("outbound_queue rejects invalid status values", () => {
        expect(() => {
            db.getRawDatabase().prepare(
                "INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status) VALUES (?, ?, ?, ?)"
            ).run("twitter", "post_x", "Hello", "invalid_status");
        }).toThrow();
    });

    // Test #3: write_audit_log immutability — DELETE blocked
    it("write_audit_log DELETE is blocked by trigger", () => {
        const outboundId = db.insertOutboundEntry(makeOutboundEntry());
        db.insertWriteAuditLog({ outbound_id: outboundId, action: "proposed" });

        expect(() => {
            db.getRawDatabase().prepare(
                "DELETE FROM write_audit_log WHERE id = 1"
            ).run();
        }).toThrow("write_audit_log is append-only");
    });

    // Test #4: write_audit_log immutability — UPDATE blocked
    it("write_audit_log UPDATE is blocked by trigger", () => {
        const outboundId = db.insertOutboundEntry(makeOutboundEntry());
        db.insertWriteAuditLog({ outbound_id: outboundId, action: "proposed" });

        expect(() => {
            db.getRawDatabase().prepare(
                "UPDATE write_audit_log SET action = 'edited' WHERE id = 1"
            ).run();
        }).toThrow("write_audit_log is append-only");
    });

    // Test #5: write_audit_log INSERT succeeds with auto timestamp
    it("write_audit_log INSERT succeeds with auto timestamp", () => {
        const outboundId = db.insertOutboundEntry(makeOutboundEntry());
        db.insertWriteAuditLog({
            outbound_id: outboundId,
            action: "proposed",
            details: "Generated from viewpoint analysis",
        });

        const rows = db.getWriteAuditLog(outboundId);
        expect(rows).toHaveLength(1);
        expect(rows[0].action).toBe("proposed");
        expect(rows[0].details).toBe("Generated from viewpoint analysis");
        expect(rows[0].created_at).toBeTruthy();
    });

    // Test #6: insertComment + getCommentsForPost roundtrip
    it("insertComment + getCommentsForPost roundtrip", () => {
        db.insertComment(makeComment({ id: "c1", post_id: "p1", likes: 10 }));
        db.insertComment(makeComment({ id: "c2", post_id: "p1", likes: 20 }));
        db.insertComment(makeComment({ id: "c3", post_id: "p2", likes: 5 }));

        const comments = db.getCommentsForPost("p1");
        expect(comments).toHaveLength(2);
        // Ordered by likes DESC
        expect(comments[0].id).toBe("c2");
        expect(comments[0].likes).toBe(20);
        expect(comments[1].id).toBe("c1");
        expect(comments[1].likes).toBe(10);

        // Different post
        const p2Comments = db.getCommentsForPost("p2");
        expect(p2Comments).toHaveLength(1);
    });

    // Test #7: insertOutboundEntry + getPendingOutbound
    it("insertOutboundEntry + getPendingOutbound filters by status", () => {
        const id1 = db.insertOutboundEntry(makeOutboundEntry({ proposed_text: "First" }));
        const id2 = db.insertOutboundEntry(makeOutboundEntry({ proposed_text: "Second" }));
        db.insertOutboundEntry(makeOutboundEntry({ proposed_text: "Third" }));

        // Mark one as sent, one as discarded
        db.updateOutboundEntry(id1, { status: "sent" });
        db.updateOutboundEntry(id2, { status: "discarded" });

        const pending = db.getPendingOutbound();
        expect(pending).toHaveLength(1);
        expect(pending[0].proposed_text).toBe("Third");
        expect(pending[0].status).toBe("pending");
    });

    // Test #8: getDailyOutboundCount 24h rolling window
    it("getDailyOutboundCount only counts sent/approved in last 24h", () => {
        // Entry within 24h, status='sent' — SHOULD COUNT
        db.getRawDatabase().prepare(`
            INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status, created_at)
            VALUES ('twitter', 'post_a', 'Text A', 'sent', datetime('now', '-1 hours'))
        `).run();

        // Entry within 24h, status='approved' — SHOULD COUNT
        db.getRawDatabase().prepare(`
            INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status, created_at)
            VALUES ('twitter', 'post_b', 'Text B', 'approved', datetime('now', '-2 hours'))
        `).run();

        // Entry OLDER than 24h, status='sent' — SHOULD NOT COUNT
        db.getRawDatabase().prepare(`
            INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status, created_at)
            VALUES ('twitter', 'post_c', 'Text C', 'sent', datetime('now', '-25 hours'))
        `).run();

        // Entry within 24h, status='discarded' — SHOULD NOT COUNT
        db.getRawDatabase().prepare(`
            INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status, created_at)
            VALUES ('twitter', 'post_d', 'Text D', 'discarded', datetime('now', '-3 hours'))
        `).run();

        // Entry within 24h, status='pending' — SHOULD NOT COUNT
        db.getRawDatabase().prepare(`
            INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status, created_at)
            VALUES ('twitter', 'post_e', 'Text E', 'pending', datetime('now', '-4 hours'))
        `).run();

        const count = db.getDailyOutboundCount();
        expect(count).toBe(2);
    });
});

// ── Config Tests ──────────────────────────────────────────────

describe("Shell 13: EngagementConfig", () => {
    // Test #9: valid config parses
    it("EngagementConfigSchema parses valid config", () => {
        const result = EngagementConfigSchema.safeParse({
            enabled: true,
            max_daily: 5,
            threshold: 0.9,
            communication_style: "Concise and analytical",
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.enabled).toBe(true);
            expect(result.data.max_daily).toBe(5);
            expect(result.data.threshold).toBe(0.9);
            expect(result.data.communication_style).toBe("Concise and analytical");
        }
    });

    // Test #10: default values
    it("EngagementConfigSchema uses correct defaults", () => {
        const result = EngagementConfigSchema.parse({});
        expect(result.enabled).toBe(false);
        expect(result.max_daily).toBe(10);
        expect(result.threshold).toBe(0.8);
        expect(result.communication_style).toBe("");
    });

    // Test #11: max_daily > 50 rejected
    it("max_daily > 50 is rejected", () => {
        const result = EngagementConfigSchema.safeParse({ max_daily: 51 });
        expect(result.success).toBe(false);
    });

    // Test #12: OperatorConfig with engagement section validates
    it("OperatorConfig with engagement section validates", () => {
        const minimalConfig = {
            security: { network_mode: "local_only" as const },
            models: { l2: "test-l2", l3: "test-l3", embedding: "test-embed" },
            dashboard: { bind_address: "127.0.0.1" as const, port: 3847 },
            engagement: {
                enabled: true,
                max_daily: 15,
                threshold: 0.75,
                communication_style: "Friendly and professional",
            },
        };

        const result = OperatorConfigSchema.safeParse(minimalConfig);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.engagement.enabled).toBe(true);
            expect(result.data.engagement.max_daily).toBe(15);
        }
    });

    it("OperatorConfig without engagement section uses defaults", () => {
        const minimalConfig = {
            security: { network_mode: "local_only" as const },
            models: { l2: "test-l2", l3: "test-l3", embedding: "test-embed" },
            dashboard: { bind_address: "127.0.0.1" as const, port: 3847 },
        };

        const result = OperatorConfigSchema.safeParse(minimalConfig);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.engagement.enabled).toBe(false);
            expect(result.data.engagement.max_daily).toBe(10);
            expect(result.data.engagement.threshold).toBe(0.8);
        }
    });
});
