// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for Shell 2 Module 7 — L3 Processor
 *
 * 11 L3 tests (#17-26 from spec + #38 stats test in l2 file)
 *
 * Numbering follows spec: shell2-scope-module7-l2l3-processors.md
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OllamaClient, OllamaChatResponse, OllamaChatRequest } from "../../src/llm/ollama_client.js";
import { OllamaTimeoutError } from "../../src/llm/ollama_client.js";
import type { DatabaseManager } from "../../src/storage/database.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { L2Output, L3Output } from "../../src/llm/output_validator.js";
import type { InterestsConfig } from "../../src/llm/sanitizer.js";
import {
    processL3,
    type L3ProcessorConfig,
    type L3Dependencies,
    type L2PassedPost,
} from "../../src/pipeline/l3_processor.js";
import * as sanitizer from "../../src/llm/sanitizer.js";
import * as validator from "../../src/llm/output_validator.js";

// ═══════════════════════════════════════════════════════════════
// Test Fixtures
// ═══════════════════════════════════════════════════════════════

function makePost(overrides: Partial<NormalizedPost> = {}): NormalizedPost {
    return {
        id: "post-1",
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "This is a test post about technology trends." },
        timestamps: {
            created: "2026-01-15T10:00:00Z",
            scraped: "2026-01-15T10:05:00Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
        ...overrides,
    };
}

function makeL2PassedPost(overrides: Partial<L2PassedPost> = {}): L2PassedPost {
    return {
        post: makePost(),
        l2Output: {
            category: "zprava",
            sentiment: 0.3,
            confidence: 0.8,
        },
        ...overrides,
    };
}

function mockChatResponse(
    content: object,
    tokenUsage?: { prompt: number; completion: number },
): OllamaChatResponse {
    return {
        message: { role: "assistant", content: JSON.stringify(content) },
        done: true,
        total_duration: 1_000_000,
        eval_count: tokenUsage?.completion ?? 10,
        prompt_eval_count: tokenUsage?.prompt ?? 50,
    };
}

const defaultInterests: InterestsConfig = {
    technology: {
        description: "Tech trends and innovations",
        weight: 0.8,
        keywords: ["AI", "software", "hardware"],
    },
};

function makeConfig(overrides: Partial<L3ProcessorConfig> = {}): L3ProcessorConfig {
    return {
        model: "qwen2.5:latest",
        truncateLimit: 8000,
        maxOutputTokens: 512,
        maxRetries: 2,
        useStructuredOutputs: true,
        relevanceThreshold: 0.3,
        cycleId: "cycle-001",
        valuesL3Fragment: '',
        ...overrides,
    };
}

function makeDeps(): { ollama: OllamaClient; db: DatabaseManager; auditLogger: AuditLogger } {
    // Mock raw database for Shell 6 RAG queries (returns empty results)
    const mockRawDb = {
        prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([]),
            get: vi.fn().mockReturnValue(undefined),
            run: vi.fn().mockReturnValue({ changes: 0 }),
        }),
    };
    return {
        ollama: {
            chat: vi.fn(),
            unloadModel: vi.fn().mockResolvedValue(undefined),
            healthCheck: vi.fn(),
            embed: vi.fn(),
            isModelLoaded: vi.fn(),
        } as unknown as OllamaClient,
        db: {
            updateFilterResult: vi.fn(),
            incrementFailureCount: vi.fn(),
            insertFilterResult: vi.fn(),
            getFilterResult: vi.fn().mockReturnValue(null),
            getRawDatabase: vi.fn().mockReturnValue(mockRawDb),
            markPostShownWithVersion: vi.fn().mockReturnValue(1),
        } as unknown as DatabaseManager,
        auditLogger: {
            log: vi.fn(),
        } as unknown as AuditLogger,
    };
}

// ═══════════════════════════════════════════════════════════════
// L3 Processor Tests (#17-26)
// ═══════════════════════════════════════════════════════════════

describe("L3 Processor", () => {
    let deps: ReturnType<typeof makeDeps>;
    let config: L3ProcessorConfig;

    beforeEach(() => {
        vi.restoreAllMocks();
        deps = makeDeps();
        config = makeConfig();
    });

    // ── Happy Path + Threshold ─────────────────────────────────

    it("Test #17: L3 happy path — relevance 0.8 → shown on dashboard", async () => {
        const post = makeL2PassedPost();
        const l3Output = { relevance: 0.8, summary: "Relevant post about technology trends and innovations.", reason: "High relevance to technology interests." };

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l3Output),
        );

        const result = await processL3([post], defaultInterests, config, deps);

        expect(result.shown).toHaveLength(1);
        expect(result.belowThreshold).toHaveLength(0);
        expect(result.failed).toHaveLength(0);
        expect(result.shown[0].status).toBe("scored");
        expect(result.shown[0].shown).toBe(true);
        expect(result.shown[0].l3Output).toEqual(l3Output);
    });

    it("Test #18: L3 below threshold — relevance 0.1 → stored, not shown", async () => {
        const post = makeL2PassedPost();
        const l3Output = { relevance: 0.1, summary: "Post about cooking recipes, not related to tech.", reason: "Low relevance to defined interests." };

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l3Output),
        );

        const result = await processL3([post], defaultInterests, config, deps);

        expect(result.shown).toHaveLength(0);
        expect(result.belowThreshold).toHaveLength(1);
        expect(result.belowThreshold[0].shown).toBe(false);
    });

    it("Test #19: L3 exact threshold — relevance 0.3 → shown (>= threshold)", async () => {
        const post = makeL2PassedPost();
        config.relevanceThreshold = 0.3;
        const l3Output = { relevance: 0.3, summary: "Marginally relevant post about science topics today.", reason: "Meets threshold for technology content." };

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l3Output),
        );

        const result = await processL3([post], defaultInterests, config, deps);

        // >= threshold → shown
        expect(result.shown).toHaveLength(1);
        expect(result.shown[0].shown).toBe(true);
    });

    // ── Retry Logic ────────────────────────────────────────────

    it("Test #20: L3 retry — same pattern as L2", async () => {
        const post = makeL2PassedPost();

        // 1st: invalid
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
            message: { role: "assistant", content: "garbled output" },
            done: true,
            total_duration: 1_000_000,
            eval_count: 5,
            prompt_eval_count: 30,
        });
        // 2nd: valid
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.7, summary: "Relevant technology post about AI developments today.", reason: "Strong relevance to AI interest area." }),
        );

        const result = await processL3([post], defaultInterests, config, deps);

        expect(result.shown).toHaveLength(1);
        expect(result.shown[0].attempts).toBe(2);
    });

    it("Test #21: L3 retry exhausted → failed", async () => {
        const post = makeL2PassedPost();
        config.maxRetries = 2;

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValue({
            message: { role: "assistant", content: "not json at all" },
            done: true,
            total_duration: 1_000_000,
            eval_count: 5,
            prompt_eval_count: 30,
        });

        const result = await processL3([post], defaultInterests, config, deps);

        expect(result.failed).toHaveLength(1);
        expect(result.failed[0].status).toBe("failed");
        expect(result.failed[0].attempts).toBe(3);
    });

    // ── DB Writes ──────────────────────────────────────────────

    it("Test #22: L3 DB write — updateFilterResult with L3 columns", async () => {
        const post = makeL2PassedPost();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.9, summary: "Highly relevant tech article about latest AI innovations.", reason: "Directly addresses technology interests." }),
        );

        await processL3([post], defaultInterests, config, deps);

        // Shell 15: L3 fields written first; the shown transition goes through
        // markPostShownWithVersion so final_status + feed_version advance atomically.
        expect(deps.db.updateFilterResult).toHaveBeenCalledWith("post-1", {
            l3_relevance: 0.9,
            l3_summary: "Highly relevant tech article about latest AI innovations.",
            l3_reason: "Directly addresses technology interests.",
        });
        expect(deps.db.markPostShownWithVersion).toHaveBeenCalledWith("post-1");
    });

    // ── Edge Cases ─────────────────────────────────────────────

    it("Test #23: L3 empty input → empty result, no LLM calls", async () => {
        const result = await processL3([], defaultInterests, config, deps);

        expect(result.shown).toHaveLength(0);
        expect(result.belowThreshold).toHaveLength(0);
        expect(result.failed).toHaveLength(0);
        expect(result.stats.total).toBe(0);
        expect(deps.ollama.chat).not.toHaveBeenCalled();
        expect(deps.ollama.unloadModel).not.toHaveBeenCalled();
    });

    // ── VRAM Management ────────────────────────────────────────

    it("Test #24: L3 VRAM — unloadModel called after batch", async () => {
        const post = makeL2PassedPost();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.5, summary: "Moderate relevance post about science and technology.", reason: "Partial match to interest profile topics." }),
        );

        await processL3([post], defaultInterests, config, deps);

        expect(deps.ollama.unloadModel).toHaveBeenCalledWith("qwen2.5:latest", { signal: undefined });
    });

    // ── TB-13 ──────────────────────────────────────────────────

    it("Test #25: L3 interests passed to buildL3Request", async () => {
        const buildSpy = vi.spyOn(sanitizer, "buildL3Request");
        const post = makeL2PassedPost();

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.6, summary: "Technology post with moderate relevance to interests.", reason: "Matches some technology keywords defined." }),
        );

        await processL3([post], defaultInterests, config, deps);

        expect(buildSpy).toHaveBeenCalledTimes(1);
        expect(buildSpy).toHaveBeenCalledWith(
            post.post,
            defaultInterests,
            expect.objectContaining({
                model: "qwen2.5:latest",
                truncateLimit: 8000,
                maxOutputTokens: 512,
            }),
            undefined, // ragContext — no feedback data in test
            '', // valuesL3Fragment — no values in test
        );
    });

    // ── Stats ──────────────────────────────────────────────────

    it("Test #26: L3 avg relevance calculated correctly", async () => {
        const posts = [
            makeL2PassedPost({ post: makePost({ id: "p1" }) }),
            makeL2PassedPost({ post: makePost({ id: "p2" }) }),
            makeL2PassedPost({ post: makePost({ id: "p3" }) }),
        ];

        // p1: 0.2 (below threshold)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.2, summary: "Low relevance post about unrelated cooking content.", reason: "Does not relate to technology interests." }),
        );
        // p2: 0.6 (shown)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.6, summary: "Moderate relevance post about upcoming tech conference.", reason: "Partially matches technology interest profile." }),
        );
        // p3: 0.8 (shown)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.8, summary: "High relevance post about artificial intelligence breakthroughs.", reason: "Highly relevant to AI technology interest." }),
        );

        const result = await processL3(posts, defaultInterests, config, deps);

        expect(result.stats.total).toBe(3);
        expect(result.stats.shown).toBe(2);
        expect(result.stats.belowThreshold).toBe(1);
        // avgRelevance = (0.2 + 0.6 + 0.8) / 3 = 0.5333...
        expect(result.stats.avgRelevance).toBeCloseTo(0.5333, 3);
    });

    // ── L3 Stats Counts ────────────────────────────────────────

    it("Test #38: L3 stats — correct counts", async () => {
        const posts = [
            makeL2PassedPost({ post: makePost({ id: "p1" }) }),
            makeL2PassedPost({ post: makePost({ id: "p2" }) }),
            makeL2PassedPost({ post: makePost({ id: "p3" }) }),
        ];

        // p1: shown
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.7, summary: "Relevant technology post about software engineering trends.", reason: "Matches technology interest well overall." }),
        );
        // p2: below threshold
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ relevance: 0.1, summary: "Post about gardening tips and outdoor activities today.", reason: "Unrelated to technology interest profile." }),
        );
        // p3: fail
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
            new OllamaTimeoutError("timeout"),
        );

        const result = await processL3(posts, defaultInterests, config, deps);

        expect(result.stats.total).toBe(3);
        expect(result.stats.shown).toBe(1);
        expect(result.stats.belowThreshold).toBe(1);
        expect(result.stats.failed).toBe(1);
    });
});
