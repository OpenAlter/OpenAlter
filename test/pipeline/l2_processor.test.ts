// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for Shell 2 Module 7 — L2 Processor + Shared Infrastructure
 *
 * 17 L2 tests + 12 shared tests = 29 tests total
 * (Tests #1-17 L2, #27-39 shared)
 *
 * Numbering follows spec: shell2-scope-module7-l2l3-processors.md
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OllamaClient, OllamaChatResponse, OllamaChatRequest } from "../../src/llm/ollama_client.js";
import { OllamaTimeoutError } from "../../src/llm/ollama_client.js";
import type { DatabaseManager } from "../../src/storage/database.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { L1PostResult } from "../../src/pipeline/l1_filter.js";
import type { ValidationResult, SemanticIssue, L2Output } from "../../src/llm/output_validator.js";
import {
    processL2,
    callWithRetry,
    supportsStructuredOutputs,
    L2_PASS_CATEGORIES,
    L2_FILTER_CATEGORIES,
    type L2ProcessorConfig,
    type L2Dependencies,
} from "../../src/pipeline/l2_processor.js";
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

function makeL1Result(overrides: Partial<L1PostResult> = {}): L1PostResult {
    return {
        post: makePost(),
        passed: true,
        reason: null,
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

function makeConfig(overrides: Partial<L2ProcessorConfig> = {}): L2ProcessorConfig {
    return {
        model: "phi3.5:latest",
        truncateLimit: 2000,
        maxOutputTokens: 256,
        maxRetries: 2,
        useStructuredOutputs: true,
        cycleId: "cycle-001",
        ...overrides,
    };
}

function makeDeps(): { ollama: OllamaClient; db: DatabaseManager; auditLogger: AuditLogger } {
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
        } as unknown as DatabaseManager,
        auditLogger: {
            log: vi.fn(),
        } as unknown as AuditLogger,
    };
}

// ═══════════════════════════════════════════════════════════════
// L2 Processor Tests (#1-17)
// ═══════════════════════════════════════════════════════════════

describe("L2 Processor", () => {
    let deps: ReturnType<typeof makeDeps>;
    let config: L2ProcessorConfig;

    beforeEach(() => {
        vi.restoreAllMocks();
        deps = makeDeps();
        config = makeConfig();
    });

    // ── Happy Path ─────────────────────────────────────────────

    it("Test #1: L2 happy path — zprava category passes", async () => {
        const post = makeL1Result();
        const l2Output = { category: "zprava", sentiment: 0.3, confidence: 0.8 };
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l2Output),
        );

        const result = await processL2([post], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.filtered).toHaveLength(0);
        expect(result.failed).toHaveLength(0);
        expect(result.passed[0].status).toBe("categorized");
        expect(result.passed[0].passed).toBe(true);
        expect(result.passed[0].l2Output).toEqual(l2Output);
    });

    it("Test #2: L2 filter category — reklama filtered", async () => {
        const post = makeL1Result();
        const l2Output = { category: "reklama", sentiment: -0.5, confidence: 0.9 };
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l2Output),
        );

        const result = await processL2([post], config, deps);

        expect(result.passed).toHaveLength(0);
        expect(result.filtered).toHaveLength(1);
        expect(result.filtered[0].status).toBe("categorized");
        expect(result.filtered[0].passed).toBe(false);
        expect(result.filtered[0].l2Output!.category).toBe("reklama");
    });

    it("Test #3: L2 all 7 pass categories recognized", async () => {
        const passCategories = ["zprava", "analyza", "nazor", "osobni", "meme", "humor", "sarkasmus"];
        const posts = passCategories.map((cat, i) =>
            makeL1Result({ post: makePost({ id: `post-${i}` }) }),
        );

        for (const cat of passCategories) {
            (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
                mockChatResponse({ category: cat, sentiment: 0.0, confidence: 0.7 }),
            );
        }

        const result = await processL2(posts, config, deps);

        expect(result.passed).toHaveLength(7);
        expect(result.filtered).toHaveLength(0);
        expect(result.stats.passed).toBe(7);
    });

    it("Test #4: L2 all 4 filter categories recognized", async () => {
        const filterCategories = ["reklama", "rage-bait", "engagement-farming", "spam"];
        const posts = filterCategories.map((cat, i) =>
            makeL1Result({ post: makePost({ id: `post-${i}` }) }),
        );

        for (const cat of filterCategories) {
            (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
                mockChatResponse({ category: cat, sentiment: -0.5, confidence: 0.9 }),
            );
        }

        const result = await processL2(posts, config, deps);

        expect(result.passed).toHaveLength(0);
        expect(result.filtered).toHaveLength(4);
        expect(result.stats.filtered).toBe(4);
    });

    it("Test #5: L2 mixed batch — some pass, some filter, some fail", async () => {
        const posts = [
            makeL1Result({ post: makePost({ id: "p1" }) }),
            makeL1Result({ post: makePost({ id: "p2" }) }),
            makeL1Result({ post: makePost({ id: "p3" }) }),
        ];

        // p1: pass (zprava)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.1, confidence: 0.8 }),
        );
        // p2: filter (spam)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "spam", sentiment: -0.3, confidence: 0.7 }),
        );
        // p3: fail (timeout)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
            new OllamaTimeoutError("timeout"),
        );

        const result = await processL2(posts, config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.filtered).toHaveLength(1);
        expect(result.failed).toHaveLength(1);
        expect(result.stats.total).toBe(3);
    });

    // ── Retry Logic ────────────────────────────────────────────

    it("Test #6: L2 retry success on 2nd attempt", async () => {
        const post = makeL1Result();

        // 1st attempt: invalid JSON
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse("not valid json" as unknown as object),
        );
        // Override content for first call to be raw string
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockReset();
        (deps.ollama.chat as ReturnType<typeof vi.fn>)
            .mockResolvedValueOnce({
                message: { role: "assistant", content: "not valid json" },
                done: true,
                total_duration: 1_000_000,
                eval_count: 10,
                prompt_eval_count: 50,
            })
            .mockResolvedValueOnce(
                mockChatResponse({ category: "zprava", sentiment: 0.5, confidence: 0.9 }),
            );

        const result = await processL2([post], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.passed[0].attempts).toBe(2);
    });

    it("Test #7: L2 retry exhausted — 3 attempts all fail", async () => {
        const post = makeL1Result();
        config.maxRetries = 2; // 3 total attempts

        // All 3 attempts: invalid JSON
        (deps.ollama.chat as ReturnType<typeof vi.fn>)
            .mockResolvedValue({
                message: { role: "assistant", content: "garbage output" },
                done: true,
                total_duration: 1_000_000,
                eval_count: 5,
                prompt_eval_count: 30,
            });

        const result = await processL2([post], config, deps);

        expect(result.failed).toHaveLength(1);
        expect(result.failed[0].status).toBe("failed");
        expect(result.failed[0].attempts).toBe(3);
    });

    it("Test #8: L2 non-retryable — immediate failure, no retry", async () => {
        const post = makeL1Result();

        // Mock validateL2Output to return non-retryable
        vi.spyOn(validator, "validateL2Output").mockReturnValue({
            valid: false,
            error: "Prompt leak detected",
            retryable: false,
        });

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValue(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.5 }),
        );

        const result = await processL2([post], config, deps);

        expect(result.failed).toHaveLength(1);
        expect(result.failed[0].attempts).toBe(1);
        // chat called only once (no retry)
        expect(deps.ollama.chat).toHaveBeenCalledTimes(1);
    });

    it("Test #9: L2 validation issues on success are preserved", async () => {
        const post = makeL1Result();
        const l2Output = { category: "nazor", sentiment: 0.5, confidence: 0.6 };

        const mockIssues: SemanticIssue[] = [
            {
                type: "category_sentiment_mismatch",
                severity: "warning",
                detail: "sentiment mismatch",
                action: "flag",
            },
        ];

        vi.spyOn(validator, "validateL2Output").mockReturnValue({
            valid: true,
            data: l2Output,
            issues: mockIssues,
        });

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(l2Output),
        );

        const result = await processL2([post], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.passed[0].issues).toHaveLength(1);
        expect(result.passed[0].issues[0].type).toBe("category_sentiment_mismatch");
    });

    it("Test #10: L2 token usage captured", async () => {
        const post = makeL1Result();

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse(
                { category: "zprava", sentiment: 0.0, confidence: 0.8 },
                { prompt: 200, completion: 50 },
            ),
        );

        const result = await processL2([post], config, deps);

        expect(result.passed[0].tokenUsage).toEqual({ prompt: 200, completion: 50 });
        expect(result.stats.totalTokensPrompt).toBe(200);
        expect(result.stats.totalTokensCompletion).toBe(50);
    });

    // ── DB Writes ──────────────────────────────────────────────

    it("Test #11: L2 DB write — updateFilterResult on success", async () => {
        const post = makeL1Result();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "analyza", sentiment: 0.2, confidence: 0.85 }),
        );

        await processL2([post], config, deps);

        expect(deps.db.updateFilterResult).toHaveBeenCalledWith("post-1", {
            l2_category: "analyza",
            l2_sentiment: 0.2,
            l2_confidence: 0.85,
            final_status: "pending_l3",
        });
    });

    it("Test #12: L2 DB write — updateFilterResult + incrementFailureCount on failure", async () => {
        const post = makeL1Result();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
            new OllamaTimeoutError("timeout"),
        );

        await processL2([post], config, deps);

        expect(deps.db.updateFilterResult).toHaveBeenCalledWith("post-1", {
            final_status: "unprocessed",
        });
        expect(deps.db.incrementFailureCount).toHaveBeenCalledWith("post-1");
    });

    // ── Edge Cases ─────────────────────────────────────────────

    it("Test #13: L2 empty input — empty result, no LLM calls", async () => {
        const result = await processL2([], config, deps);

        expect(result.passed).toHaveLength(0);
        expect(result.filtered).toHaveLength(0);
        expect(result.failed).toHaveLength(0);
        expect(result.stats.total).toBe(0);
        expect(deps.ollama.chat).not.toHaveBeenCalled();
        expect(deps.ollama.unloadModel).not.toHaveBeenCalled();
    });

    // ── VRAM Management ────────────────────────────────────────

    it("Test #14: L2 VRAM — unloadModel called after batch", async () => {
        const post = makeL1Result();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.7 }),
        );

        await processL2([post], config, deps);

        expect(deps.ollama.unloadModel).toHaveBeenCalledWith("phi3.5:latest", { signal: undefined });
    });

    // ── TB-13: Module 4 Delegation ─────────────────────────────

    it("Test #15: L2 request uses buildL2Request (TB-13)", async () => {
        const buildSpy = vi.spyOn(sanitizer, "buildL2Request");
        const post = makeL1Result();

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.8 }),
        );

        await processL2([post], config, deps);

        expect(buildSpy).toHaveBeenCalledTimes(1);
        // Verify chat received the request FROM buildL2Request
        const chatCall = (deps.ollama.chat as ReturnType<typeof vi.fn>).mock.calls[0][0] as OllamaChatRequest;
        expect(chatCall.model).toBe("phi3.5:latest");
        expect(chatCall.messages).toHaveLength(2);
        expect(chatCall.messages[0].role).toBe("system");
    });

    // ── OllamaClient Error Handling ────────────────────────────

    it("Test #16: L2 Ollama error (timeout) → caught, post marked failed", async () => {
        const post = makeL1Result();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
            new OllamaTimeoutError("request timed out after 120s"),
        );

        const result = await processL2([post], config, deps);

        expect(result.failed).toHaveLength(1);
        expect(result.failed[0].status).toBe("failed");
        expect(result.failed[0].error).toContain("timed out");
        // Should NOT throw — caught by processOneL2
    });

    // ── L2 filtered category DB write ──────────────────────────

    it("Test #17: L2 filtered post has final_status 'filtered_l2'", async () => {
        const post = makeL1Result();
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "spam", sentiment: -0.8, confidence: 0.95 }),
        );

        await processL2([post], config, deps);

        expect(deps.db.updateFilterResult).toHaveBeenCalledWith("post-1", {
            l2_category: "spam",
            l2_sentiment: -0.8,
            l2_confidence: 0.95,
            final_status: "filtered_l2",
        });
    });
});

// ═══════════════════════════════════════════════════════════════
// Shared Tests — supportsStructuredOutputs (#27-32)
// ═══════════════════════════════════════════════════════════════

describe("supportsStructuredOutputs", () => {
    it("Test #27: version '0.5.1' → true", () => {
        expect(supportsStructuredOutputs("0.5.1")).toBe(true);
    });

    it("Test #28: version '0.4.7' → false", () => {
        expect(supportsStructuredOutputs("0.4.7")).toBe(false);
    });

    it("Test #29: version null → false", () => {
        expect(supportsStructuredOutputs(null)).toBe(false);
    });

    it("Test #30: version '1.0.0' → true", () => {
        expect(supportsStructuredOutputs("1.0.0")).toBe(true);
    });

    it("Test #31: version '' → false", () => {
        expect(supportsStructuredOutputs("")).toBe(false);
    });

    it("Test #32: version 'abc' → false", () => {
        expect(supportsStructuredOutputs("abc")).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════
// Shared Tests — Structured Outputs Integration (#33-34)
// ═══════════════════════════════════════════════════════════════

describe("Structured Outputs integration", () => {
    let deps: ReturnType<typeof makeDeps>;

    beforeEach(() => {
        vi.restoreAllMocks();
        deps = makeDeps();
    });

    it("Test #33: useStructuredOutputs=true → format is JsonSchema object", async () => {
        const config = makeConfig({ useStructuredOutputs: true });
        const post = makeL1Result();

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.8 }),
        );

        await processL2([post], config, deps);

        const chatCall = (deps.ollama.chat as ReturnType<typeof vi.fn>).mock.calls[0][0] as OllamaChatRequest;
        // format should be the L2_FORMAT_SCHEMA object, not "json" string
        expect(typeof chatCall.format).toBe("object");
    });

    it("Test #34: useStructuredOutputs=false → format is 'json' string", async () => {
        const config = makeConfig({ useStructuredOutputs: false });
        const post = makeL1Result();

        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.8 }),
        );

        await processL2([post], config, deps);

        const chatCall = (deps.ollama.chat as ReturnType<typeof vi.fn>).mock.calls[0][0] as OllamaChatRequest;
        expect(chatCall.format).toBe("json");
    });
});

// ═══════════════════════════════════════════════════════════════
// Shared Tests — callWithRetry (#35-36)
// ═══════════════════════════════════════════════════════════════

describe("callWithRetry", () => {
    let mockAuditLogger: AuditLogger;

    beforeEach(() => {
        vi.restoreAllMocks();
        mockAuditLogger = { log: vi.fn() } as unknown as AuditLogger;
    });

    it("Test #35: retryable failure → retries up to maxRetries", async () => {
        let callCount = 0;
        const chatFn = vi.fn(async () => {
            callCount++;
            return "invalid json";
        });
        const validateFn = vi.fn((_raw: string): ValidationResult<{ x: number }> => ({
            valid: false,
            error: "JSON parse failed",
            retryable: true,
        }));

        const result = await callWithRetry(
            chatFn, validateFn, 2, mockAuditLogger, { postId: "p1", layer: "l2", cycleId: "test-cycle", model: "test-model" },
        );

        expect(result.status).toBe("failed");
        expect(result.attempts).toBe(3); // maxRetries=2 → 3 total
        expect(chatFn).toHaveBeenCalledTimes(3);
    });

    it("Test #36: non-retryable → no retry", async () => {
        const chatFn = vi.fn(async () => "some output");
        const validateFn = vi.fn((_raw: string): ValidationResult<{ x: number }> => ({
            valid: false,
            error: "Prompt leak detected",
            retryable: false,
        }));

        const result = await callWithRetry(
            chatFn, validateFn, 2, mockAuditLogger, { postId: "p1", layer: "l2", cycleId: "test-cycle", model: "test-model" },
        );

        expect(result.status).toBe("failed");
        expect(result.attempts).toBe(1); // Stopped immediately
        expect(chatFn).toHaveBeenCalledTimes(1);
        if (result.status === "failed") {
            expect(result.retryable).toBe(false);
        }
    });
});

// ═══════════════════════════════════════════════════════════════
// Shared Tests — Stats (#37-38)
// ═══════════════════════════════════════════════════════════════

describe("L2 stats", () => {
    let deps: ReturnType<typeof makeDeps>;

    beforeEach(() => {
        vi.restoreAllMocks();
        deps = makeDeps();
    });

    it("Test #37: L2 stats — correct counts", async () => {
        const config = makeConfig();
        const posts = [
            makeL1Result({ post: makePost({ id: "p1" }) }),
            makeL1Result({ post: makePost({ id: "p2" }) }),
            makeL1Result({ post: makePost({ id: "p3" }) }),
        ];

        // p1: pass
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "zprava", sentiment: 0.0, confidence: 0.8 }),
        );
        // p2: filter
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
            mockChatResponse({ category: "spam", sentiment: -0.5, confidence: 0.9 }),
        );
        // p3: fail (timeout)
        (deps.ollama.chat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
            new OllamaTimeoutError("timeout"),
        );

        const result = await processL2(posts, config, deps);

        expect(result.stats.total).toBe(3);
        expect(result.stats.passed).toBe(1);
        expect(result.stats.filtered).toBe(1);
        expect(result.stats.failed).toBe(1);
    });
});

// ═══════════════════════════════════════════════════════════════
// L2 Category Constants Validation (#39)
// ═══════════════════════════════════════════════════════════════

describe("L2 category sets", () => {
    it("Test #39: L2_PASS + L2_FILTER covers all 11 L2OutputSchema categories", () => {
        // Verify no overlap
        for (const cat of L2_PASS_CATEGORIES) {
            expect(L2_FILTER_CATEGORIES.has(cat)).toBe(false);
        }
        // Verify total coverage
        expect(L2_PASS_CATEGORIES.size + L2_FILTER_CATEGORIES.size).toBe(11);
        // Verify specific memberships
        expect(L2_PASS_CATEGORIES.has("zprava")).toBe(true);
        expect(L2_PASS_CATEGORIES.has("sarkasmus")).toBe(true);
        expect(L2_FILTER_CATEGORIES.has("spam")).toBe(true);
        expect(L2_FILTER_CATEGORIES.has("engagement-farming")).toBe(true);
    });
});
