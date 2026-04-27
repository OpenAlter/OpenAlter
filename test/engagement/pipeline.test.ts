// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Engagement Pipeline Tests
 * Tests: 7 (#8–#14)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runEngagementPipeline } from "../../src/engagement/pipeline.js";
import type {
    EngagementPost,
    EngagementPipelineConfig,
} from "../../src/engagement/pipeline.js";
import { DatabaseManager } from "../../src/storage/database.js";
import type { OllamaClient } from "../../src/llm/ollama_client.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ── Mock runOutboundFilter ────────────────────────────────────

vi.mock("../../src/outbound/filter.js", () => ({
    runOutboundFilter: vi.fn(),
    insertOutboundAudit: vi.fn(),
}));

import { runOutboundFilter } from "../../src/outbound/filter.js";

// ── Mock viewpoint_builder + draft_generator ──────────────────

vi.mock("../../src/engagement/viewpoint_builder.js", () => ({
    buildViewpoint: vi.fn(),
}));

vi.mock("../../src/engagement/draft_generator.js", () => ({
    generateDraft: vi.fn(),
}));

import { buildViewpoint } from "../../src/engagement/viewpoint_builder.js";
import { generateDraft } from "../../src/engagement/draft_generator.js";

// ── Helpers ───────────────────────────────────────────────────

function makeMockOllama() {
    return {
        chat: vi.fn(),
        embed: vi.fn(),
        unloadModel: vi.fn(),
        healthCheck: vi.fn(),
        isModelLoaded: vi.fn(),
    } as unknown as OllamaClient;
}

function makeMockAuditLogger(): AuditLogger {
    return { log: vi.fn() } as unknown as AuditLogger;
}

function makePost(id: string, relevance: number = 0.9): EngagementPost {
    return {
        post: {
            id,
            author: { handle: "testuser" },
            content: { text: "Test post about AI" },
        },
        l3Output: { relevance },
    };
}

function makeConfig(overrides?: Partial<EngagementPipelineConfig>): EngagementPipelineConfig {
    return {
        engagement: {
            enabled: true,
            max_daily: 10,
            threshold: 0.8,
            communication_style: "analytical",
        },
        ethicalBoundaries: ["no hate speech"],
        operatorIdentity: { name: "Test Operator" },
        communicationStyle: "analytical",
        operatorValues: ["epistemic rigor"],
        viewpointModel: "test-l3",
        draftModel: "test-l3",
        ...overrides,
    };
}

function mockSuccessfulPipeline() {
    vi.mocked(buildViewpoint).mockResolvedValue({
        topic: "AI regulation",
        viewpoint: "Regulation is important.",
        confidence: 0.85,
    });

    vi.mocked(generateDraft).mockResolvedValue({
        draft: "Great insight on AI regulation.",
        reasoning: "Regulation is important.",
    });

    vi.mocked(runOutboundFilter).mockResolvedValue({
        passed: true,
        scrubbed_text: "Great insight on AI regulation.",
        pii: { text: "Great insight on AI regulation.", actions: [], piiDetected: false },
        metadata: { actions: [], timing_logged: false },
        boundary: { result: "pass", violated_boundary: null, confidence: 0, suggestion: null },
        action: "pass",
    });
}

// ── Test Suite ────────────────────────────────────────────────

describe("Shell 13 M3: Engagement Pipeline", () => {
    let db: DatabaseManager;
    let tmpDir: string;
    let ollama: ReturnType<typeof makeMockOllama>;
    let auditLogger: ReturnType<typeof makeMockAuditLogger>;

    beforeEach(() => {
        tmpDir = mkdtempSync(join(tmpdir(), "shell13-m3-"));
        db = new DatabaseManager(join(tmpDir, "test.db"));
        db.initialize();
        ollama = makeMockOllama();
        auditLogger = makeMockAuditLogger();
        vi.clearAllMocks();
    });

    afterEach(() => {
        db.close();
        rmSync(tmpDir, { recursive: true, force: true });
    });

    // Test #8: W7 — skips when enabled=false
    it("W7: skips all processing when enabled=false", async () => {
        mockSuccessfulPipeline();
        const result = await runEngagementPipeline(
            [makePost("p1")],
            makeConfig({ engagement: { enabled: false, max_daily: 10, threshold: 0.8, communication_style: "" } }),
            { db, ollama, auditLogger },
        );
        expect(result.proposalsGenerated).toBe(0);
        expect(result.postsProcessed).toBe(0);
    });

    // Test #9: W2 — rate limit hit
    it("W2: stops when daily count >= max_daily", async () => {
        mockSuccessfulPipeline();

        // Pre-fill outbound_queue to hit max_daily
        for (let i = 0; i < 10; i++) {
            db.getRawDatabase().prepare(`
                INSERT INTO outbound_queue (platform, target_post_id, proposed_text, status)
                VALUES ('twitter', 'fill_${i}', 'text', 'approved')
            `).run();
        }

        const result = await runEngagementPipeline(
            [makePost("p1")],
            makeConfig({ engagement: { enabled: true, max_daily: 10, threshold: 0.8, communication_style: "" } }),
            { db, ollama, auditLogger },
        );
        expect(result.rateLimitHit).toBe(true);
        expect(result.proposalsGenerated).toBe(0);
    });

    // Test #10: W6 PII scrub — scrubbed text stored in queue
    it("W6: uses scrubbed text from outbound filter in queue", async () => {
        vi.mocked(buildViewpoint).mockResolvedValue({
            topic: "AI topic",
            viewpoint: "Important viewpoint.",
            confidence: 0.9,
        });
        vi.mocked(generateDraft).mockResolvedValue({
            draft: "Original draft with John Smith name.",
            reasoning: "Important viewpoint.",
        });
        vi.mocked(runOutboundFilter).mockResolvedValue({
            passed: true,
            scrubbed_text: "Original draft with [NAME] name.",
            pii: { text: "Original draft with [NAME] name.", actions: [{ type: "name_removed", original: "[REDACTED]", replacement: "[NAME]" }], piiDetected: true },
            metadata: { actions: [], timing_logged: false },
            boundary: { result: "pass", violated_boundary: null, confidence: 0, suggestion: null },
            action: "pass",
        });

        await runEngagementPipeline(
            [makePost("p1")],
            makeConfig(),
            { db, ollama, auditLogger },
        );

        const pending = db.getPendingOutbound();
        expect(pending).toHaveLength(1);
        expect(pending[0].proposed_text).toBe("Original draft with [NAME] name.");
    });

    // Test #11: W6 boundary block → proposal skipped
    it("W6: blocks proposal on boundary violation", async () => {
        vi.mocked(buildViewpoint).mockResolvedValue({
            topic: "topic",
            viewpoint: "viewpoint.",
            confidence: 0.9,
        });
        vi.mocked(generateDraft).mockResolvedValue({
            draft: "Some controversial text.",
            reasoning: "viewpoint.",
        });
        vi.mocked(runOutboundFilter).mockResolvedValue({
            passed: false,
            scrubbed_text: "Some controversial text.",
            pii: { text: "Some controversial text.", actions: [], piiDetected: false },
            metadata: { actions: [], timing_logged: false },
            boundary: { result: "block", violated_boundary: "no hate speech", confidence: 0.9, suggestion: null },
            action: "block",
        });

        const result = await runEngagementPipeline(
            [makePost("p1")],
            makeConfig(),
            { db, ollama, auditLogger },
        );
        expect(result.proposalsBlocked).toBe(1);
        expect(result.proposalsGenerated).toBe(0);
        expect(db.getPendingOutbound()).toHaveLength(0);
    });

    // Test #12: W5 — write_audit_log and outbound_queue both created atomically
    it("W5: creates both outbound_queue and write_audit_log entries", async () => {
        mockSuccessfulPipeline();

        await runEngagementPipeline(
            [makePost("p1")],
            makeConfig(),
            { db, ollama, auditLogger },
        );

        const pending = db.getPendingOutbound();
        expect(pending).toHaveLength(1);

        const auditLog = db.getWriteAuditLog(pending[0].id);
        expect(auditLog).toHaveLength(1);
        expect(auditLog[0].action).toBe("proposed");
        expect(auditLog[0].outbound_id).toBe(pending[0].id);
    });

    // Test #13: W1 — outbound_queue entry created with correct fields
    it("W1: creates outbound_queue entry with correct target_post_id", async () => {
        mockSuccessfulPipeline();

        await runEngagementPipeline(
            [makePost("tw_specific_123")],
            makeConfig(),
            { db, ollama, auditLogger },
        );

        const pending = db.getPendingOutbound();
        expect(pending).toHaveLength(1);
        expect(pending[0].target_post_id).toBe("tw_specific_123");
        expect(pending[0].status).toBe("pending");
        expect(pending[0].proposed_text).toBe("Great insight on AI regulation.");
    });

    // Test #14: LLM failure non-fatal — pipeline completes
    it("handles LLM failure gracefully without throwing", async () => {
        vi.mocked(buildViewpoint).mockResolvedValue(null);

        const result = await runEngagementPipeline(
            [makePost("p1")],
            makeConfig(),
            { db, ollama, auditLogger },
        );

        expect(result.proposalsGenerated).toBe(0);
        expect(result.viewpointSkipped).toBe(1);
        // No throw — pipeline completed
        expect(result.postsProcessed).toBe(1);
    });
});
