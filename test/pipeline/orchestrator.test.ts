// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 8 — Pipeline Orchestrator Tests
 * 27 tests covering full cycle, partial failures, VRAM management,
 * poison pill detection, buildPipelineConfig, and error handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { OllamaClient } from "../../src/llm/ollama_client.js";
import type { DatabaseManager, FilterResult } from "../../src/storage/database.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import type { L1FilterResult, L1PostResult } from "../../src/pipeline/l1_filter.js";
import type {
    L2ProcessorResult,
    L2PostResult,
} from "../../src/pipeline/l2_processor.js";
import type {
    L3ProcessorResult,
    L3PostResult,
    L2PassedPost,
} from "../../src/pipeline/l3_processor.js";
import type { L2Output, L3Output } from "../../src/llm/output_validator.js";
import type { OperatorConfig, FiltersConfig } from "../../src/config/schemas.js";
import type {
    PipelineConfig,
    PipelineDependencies,
    CycleResult,
} from "../../src/pipeline/orchestrator.js";
import { runCycle, buildPipelineConfig } from "../../src/pipeline/orchestrator.js";

// ── Mock downstream modules ──────────────────────────────────
vi.mock("../../src/pipeline/l1_filter.js", () => ({
    filterL1: vi.fn(),
}));

vi.mock("../../src/pipeline/l2_processor.js", () => ({
    processL2: vi.fn(),
    supportsStructuredOutputs: vi.fn(),
    L2_PASS_CATEGORIES: new Set([
        "zprava", "analyza", "nazor", "osobni", "meme", "humor", "sarkasmus",
    ]),
    L2_FILTER_CATEGORIES: new Set([
        "reklama", "rage-bait", "engagement-farming", "spam",
    ]),
}));

vi.mock("../../src/pipeline/l3_processor.js", () => ({
    processL3: vi.fn(),
}));

vi.mock("../../src/pipeline/anomaly_detector.js", () => ({
    detectAnomalies: vi.fn().mockReturnValue([]),
}));

import { filterL1 } from "../../src/pipeline/l1_filter.js";
import { processL2 } from "../../src/pipeline/l2_processor.js";
import { processL3 } from "../../src/pipeline/l3_processor.js";
import { detectAnomalies } from "../../src/pipeline/anomaly_detector.js";
import type { Anomaly } from "../../src/pipeline/anomaly_detector.js";

// ── Helpers ──────────────────────────────────────────────────

function makePost(overrides?: Partial<NormalizedPost>): NormalizedPost {
    const id = overrides?.id ?? `post-${Math.random().toString(36).slice(2, 8)}`;
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content.", lang: "cs" },
        media: undefined,
        metrics: { likes: 5, reposts: 1, replies: 0 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: `https://twitter.com/testuser/status/${id}`,
        ...overrides,
    };
}

function makeL2Output(overrides?: Partial<L2Output>): L2Output {
    return {
        category: "zprava",
        sentiment: 0.6,
        confidence: 0.85,
        ...overrides,
    } as L2Output;
}

function makeL3Output(overrides?: Partial<L3Output>): L3Output {
    return {
        relevance: 0.7,
        summary: "Test summary",
        reason: "Relevant to interests",
        ...overrides,
    } as L3Output;
}

function mockL1Result(
    passedPosts: NormalizedPost[],
    filteredPosts: NormalizedPost[],
): L1FilterResult {
    return {
        passed: passedPosts.map((post) => ({
            post,
            passed: true,
            reason: null,
            embedding: new Float32Array([1, 0, 0]),
        })),
        filtered: filteredPosts.map((post) => ({
            post,
            passed: false,
            reason: "blocklist_account" as const,
        })),
        stats: {
            total: passedPosts.length + filteredPosts.length,
            passed: passedPosts.length,
            blocklist_account: filteredPosts.length,
            blocklist_keyword: 0,
            language: 0,
            dedup: 0,
            errors: 0,
        },
    };
}

function mockL2Result(
    passedPosts: NormalizedPost[],
    filteredPosts: NormalizedPost[],
    failedPosts: NormalizedPost[] = [],
): L2ProcessorResult {
    return {
        passed: passedPosts.map((post) => ({
            post,
            status: "categorized" as const,
            l2Output: makeL2Output(),
            passed: true,
            issues: [],
            attempts: 1,
            tokenUsage: { prompt: 100, completion: 50 },
            error: null,
        })),
        filtered: filteredPosts.map((post) => ({
            post,
            status: "categorized" as const,
            l2Output: makeL2Output({ category: "spam" as L2Output["category"] }),
            passed: false,
            issues: [],
            attempts: 1,
            tokenUsage: { prompt: 100, completion: 50 },
            error: null,
        })),
        failed: failedPosts.map((post) => ({
            post,
            status: "failed" as const,
            l2Output: null,
            passed: false,
            issues: [],
            attempts: 3,
            tokenUsage: null,
            error: "LLM error",
        })),
        stats: {
            total: passedPosts.length + filteredPosts.length + failedPosts.length,
            passed: passedPosts.length,
            filtered: filteredPosts.length,
            failed: failedPosts.length,
            totalRetries: failedPosts.length * 2,
            totalTokensPrompt: (passedPosts.length + filteredPosts.length) * 100,
            totalTokensCompletion: (passedPosts.length + filteredPosts.length) * 50,
        },
    };
}

function mockL3Result(
    shownPosts: { post: NormalizedPost; l2Output: L2Output }[],
    belowPosts: { post: NormalizedPost; l2Output: L2Output }[] = [],
    failedPosts: { post: NormalizedPost; l2Output: L2Output }[] = [],
): L3ProcessorResult {
    return {
        shown: shownPosts.map(({ post, l2Output }) => ({
            post,
            status: "scored" as const,
            l3Output: makeL3Output({ relevance: 0.7 }),
            l2Output,
            shown: true,
            issues: [],
            attempts: 1,
            tokenUsage: { prompt: 200, completion: 100 },
            error: null,
        })),
        belowThreshold: belowPosts.map(({ post, l2Output }) => ({
            post,
            status: "scored" as const,
            l3Output: makeL3Output({ relevance: 0.1 }),
            l2Output,
            shown: false,
            issues: [],
            attempts: 1,
            tokenUsage: { prompt: 200, completion: 100 },
            error: null,
        })),
        failed: failedPosts.map(({ post, l2Output }) => ({
            post,
            status: "failed" as const,
            l3Output: null,
            l2Output,
            shown: false,
            issues: [],
            attempts: 3,
            tokenUsage: null,
            error: "L3 error",
        })),
        stats: {
            total: shownPosts.length + belowPosts.length + failedPosts.length,
            shown: shownPosts.length,
            belowThreshold: belowPosts.length,
            failed: failedPosts.length,
            totalRetries: failedPosts.length * 2,
            totalTokensPrompt: (shownPosts.length + belowPosts.length) * 200,
            totalTokensCompletion: (shownPosts.length + belowPosts.length) * 100,
            avgRelevance: shownPosts.length > 0 ? 0.7 : 0,
        },
    };
}

function makeConfig(overrides?: Partial<PipelineConfig>): PipelineConfig {
    return {
        l1: {
            mutedAccounts: [],
            mutedKeywords: [],
            dedupThreshold: 0.95,
            dedupWindowDays: 7,
            languageDetection: true,
            allowedLanguages: ["cs", "en", "sk"],
            embeddingModel: "nomic-embed-text",
        },
        l2: {
            model: "llama3.2:3b",
            truncateLimit: 2000,
            maxOutputTokens: 256,
            maxRetries: 2,
            useStructuredOutputs: true,
            cycleId: "cycle-test-001",
        },
        l3: {
            model: "llama3.1:8b",
            truncateLimit: 8000,
            maxOutputTokens: 512,
            maxRetries: 2,
            useStructuredOutputs: true,
            relevanceThreshold: 0.3,
            cycleId: "cycle-test-001",
        },
        interests: {
            tech: { description: "Technology news", weight: 0.8, keywords: ["AI", "ML"] },
        },
        modelSwapDelayMs: 2000,
        maxFailuresBeforePermanent: 3,
        cycleId: "cycle-test-001",
        ...overrides,
    };
}

// ── Mock dependencies ────────────────────────────────────────

let mockOllama: Record<string, ReturnType<typeof vi.fn>>;
let mockDb: Record<string, ReturnType<typeof vi.fn>>;
let mockAuditLogger: Record<string, ReturnType<typeof vi.fn>>;
let deps: PipelineDependencies;

function setupDeps(): void {
    mockOllama = {
        chat: vi.fn(),
        unloadModel: vi.fn().mockResolvedValue(undefined),
        healthCheck: vi.fn(),
        embed: vi.fn(),
    };

    mockDb = {
        insertPost: vi.fn(),
        insertFilterResult: vi.fn().mockReturnValue(true),
        updateFilterResult: vi.fn(),
        incrementFailureCount: vi.fn(),
        insertCycleMetrics: vi.fn(),
        getFilterResult: vi.fn().mockReturnValue(null),
        getRecentEmbeddings: vi.fn(),
        insertEmbedding: vi.fn(),
        getRecentCycleMetrics: vi.fn().mockReturnValue([]),
        getRetryablePosts: vi.fn().mockReturnValue([]),
        insertQuarantine: vi.fn(),
    };

    mockAuditLogger = {
        log: vi.fn(),
    };

    deps = {
        ollama: mockOllama as unknown as OllamaClient,
        db: mockDb as unknown as DatabaseManager,
        auditLogger: mockAuditLogger as unknown as AuditLogger,
    };
}

// ═══════════════════════════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════════════════════════

describe("Pipeline Orchestrator", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setupDeps();
        // Re-establish default mock return after clearAllMocks resets it
        vi.mocked(detectAnomalies).mockReturnValue([]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    // ── Full Cycle (Tests 1-4) ────────────────────────────

    describe("Full Cycle", () => {
        it("Test 1: Full cycle happy path — L1 → L2 → L3 completes", async () => {
            const posts = [makePost({ id: "p1" }), makePost({ id: "p2" }), makePost({ id: "p3" })];
            const config = makeConfig();

            const l1Passed = [posts[0], posts[1]];
            const l1Filtered = [posts[2]];
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(l1Passed, l1Filtered));

            const l2Passed = [posts[0]];
            const l2Filtered = [posts[1]];
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(l2Passed, l2Filtered));

            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            const result = await runCycle(posts, config, deps);

            expect(result.success).toBe(true);
            expect(result.cycleId).toBe("cycle-test-001");
            expect(result.error).toBeNull();
            expect(result.failedStage).toBeNull();
            expect(result.l1Result).not.toBeNull();
            expect(result.l2Result).not.toBeNull();
            expect(result.l3Result).not.toBeNull();
            expect(result.stats.totalPosts).toBe(3);
            expect(result.stats.passedL1).toBe(2);
            expect(result.stats.passedL2).toBe(1);
            expect(result.stats.finalShown).toBe(1);
            expect(result.stats.filteredL1).toBe(1);
            expect(result.stats.filteredL2).toBe(1);
        });

        it("Test 2: Empty posts array — cycle completes with zeros", async () => {
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], []));

            const result = await runCycle([], config, deps);

            expect(result.success).toBe(true);
            expect(result.stats.totalPosts).toBe(0);
            expect(result.stats.passedL1).toBe(0);
        });

        it("Test 3: All posts filtered at L1 — L2/L3 not called", async () => {
            const posts = [makePost({ id: "p1" }), makePost({ id: "p2" })];
            const config = makeConfig();

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], posts));

            const result = await runCycle(posts, config, deps);

            expect(result.success).toBe(true);
            expect(result.stats.passedL1).toBe(0);
            expect(result.stats.filteredL1).toBe(2);
            expect(result.l2Result).toBeNull();
            expect(result.l3Result).toBeNull();
            expect(vi.mocked(processL2)).not.toHaveBeenCalled();
            expect(vi.mocked(processL3)).not.toHaveBeenCalled();
        });

        it("Test 4: CycleResult always contains cycleId", async () => {
            const config = makeConfig({ cycleId: "unique-id-42" });
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], []));

            const result = await runCycle([], config, deps);

            expect(result.cycleId).toBe("unique-id-42");
        });
    });

    // ── DB Initialization (Tests 5-6) ─────────────────────

    describe("DB Initialization", () => {
        it("Test 5: insertPost called for each post", async () => {
            const posts = [makePost({ id: "a" }), makePost({ id: "b" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], posts));

            await runCycle(posts, config, deps);

            expect(mockDb.insertPost).toHaveBeenCalledTimes(2);
        });

        it("Test 6: insertFilterResult called for each post BEFORE processL2", async () => {
            const posts = [makePost({ id: "x" }), makePost({ id: "y" })];
            const config = makeConfig();

            const callOrder: string[] = [];

            mockDb.insertFilterResult.mockImplementation(() => {
                callOrder.push("insertFilterResult");
                return true;
            });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockImplementation(async () => {
                callOrder.push("processL2");
                return mockL2Result(posts, []);
            });
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result(posts.map((p) => ({ post: p, l2Output: makeL2Output() }))),
            );

            await runCycle(posts, config, deps);

            const insertIdx = callOrder.indexOf("insertFilterResult");
            const l2Idx = callOrder.indexOf("processL2");
            expect(insertIdx).not.toBe(-1);
            expect(l2Idx).not.toBe(-1);
            expect(insertIdx).toBeLessThan(l2Idx);
        });
    });

    // ── L1 Processing (Tests 7-8) ─────────────────────────

    describe("L1 Processing", () => {
        it("Test 7: filterL1 called with correct arguments", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], posts));

            await runCycle(posts, config, deps);

            expect(vi.mocked(filterL1)).toHaveBeenCalledTimes(1);
            const [passedPosts, l1Config, l1Deps] = vi.mocked(filterL1).mock.calls[0];
            expect(passedPosts).toEqual(posts);
            expect(l1Config).toEqual(config.l1);
        });

        it("Test 8: L1 passed posts get filter_result updated to pending_l2", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            await runCycle(posts, config, deps);

            expect(mockDb.updateFilterResult).toHaveBeenCalledWith("p1", {
                l1_passed: 1,
                final_status: "pending_l2",
            });
        });
    });

    // ── VRAM Management (Tests 9-11) ──────────────────────

    describe("VRAM Management", () => {
        it("Test 9: VRAM swap delay applied when L2 and L3 models differ", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig({
                l2: {
                    model: "llama3.2:3b",
                    truncateLimit: 2000,
                    maxOutputTokens: 256,
                    maxRetries: 2,
                    useStructuredOutputs: true,
                    cycleId: "cycle-test-001",
                },
                l3: {
                    model: "llama3.1:8b",
                    truncateLimit: 8000,
                    maxOutputTokens: 512,
                    maxRetries: 2,
                    useStructuredOutputs: true,
                    relevanceThreshold: 0.3,
                    cycleId: "cycle-test-001",
                },
                modelSwapDelayMs: 100, // Short delay for test
            });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            const start = Date.now();
            await runCycle(posts, config, deps);
            const elapsed = Date.now() - start;

            // With 100ms delay, we should see at least 80ms (accounting for timing jitter)
            expect(elapsed).toBeGreaterThanOrEqual(80);
            expect(vi.mocked(processL3)).toHaveBeenCalled();
        });

        it("Test 10: No delay when L2 and L3 use the same model", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig({
                l2: {
                    model: "same-model",
                    truncateLimit: 2000,
                    maxOutputTokens: 256,
                    maxRetries: 2,
                    useStructuredOutputs: true,
                    cycleId: "cycle-test-001",
                },
                l3: {
                    model: "same-model",
                    truncateLimit: 8000,
                    maxOutputTokens: 512,
                    maxRetries: 2,
                    useStructuredOutputs: true,
                    relevanceThreshold: 0.3,
                    cycleId: "cycle-test-001",
                },
                modelSwapDelayMs: 5000, // Large delay — should be skipped
            });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            const start = Date.now();
            await runCycle(posts, config, deps);
            const elapsed = Date.now() - start;

            // Should NOT have the 5000ms delay
            expect(elapsed).toBeLessThan(3000);
            expect(vi.mocked(processL3)).toHaveBeenCalled();
        });

        it("Test 11: Embedding model unloaded after L1", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();

            const callOrder: string[] = [];

            vi.mocked(filterL1).mockImplementation(async () => {
                callOrder.push("filterL1");
                return mockL1Result(posts, []);
            });

            mockOllama.unloadModel.mockImplementation(async () => {
                callOrder.push("unloadModel");
            });

            vi.mocked(processL2).mockImplementation(async () => {
                callOrder.push("processL2");
                return mockL2Result(posts, []);
            });
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            await runCycle(posts, config, deps);

            expect(mockOllama.unloadModel).toHaveBeenCalledWith("nomic-embed-text", { signal: undefined });

            const l1Idx = callOrder.indexOf("filterL1");
            const unloadIdx = callOrder.indexOf("unloadModel");
            const l2Idx = callOrder.indexOf("processL2");
            expect(l1Idx).toBeLessThan(unloadIdx);
            expect(unloadIdx).toBeLessThan(l2Idx);
        });
    });

    // ── Audit Logging (Tests 12-14) ───────────────────────

    describe("Audit Logging", () => {
        it("Test 12: cycle_start logged at beginning", async () => {
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], []));

            await runCycle([], config, deps);

            expect(mockAuditLogger.log).toHaveBeenCalledWith(
                "system",
                "cycle_start",
                config.cycleId,
                expect.any(Object),
            );
        });

        it("Test 13: cycle_complete logged at end on success", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            await runCycle(posts, config, deps);

            expect(mockAuditLogger.log).toHaveBeenCalledWith(
                "system",
                "cycle_complete",
                config.cycleId,
                expect.objectContaining({ totalPosts: 1 }),
            );
        });

        it("Test 14: cycle_error logged on failure", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockRejectedValueOnce(new Error("L1 crashed"));

            await runCycle(posts, config, deps);

            expect(mockAuditLogger.log).toHaveBeenCalledWith(
                "system",
                "cycle_error",
                config.cycleId,
                expect.objectContaining({ error: "L1 crashed" }),
            );
        });
    });

    // ── Partial Failures (Tests 15-17) ────────────────────

    describe("Partial Failures", () => {
        it("Test 15: L2 throws → CycleResult has L1 results, success=false", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockRejectedValueOnce(new Error("Ollama down"));

            const result = await runCycle(posts, config, deps);

            expect(result.success).toBe(false);
            expect(result.failedStage).toBe("l2");
            expect(result.l1Result).not.toBeNull();
            expect(result.l2Result).toBeNull();
            expect(result.l3Result).toBeNull();
            expect(result.error).toBe("Ollama down");
        });

        it("Test 16: L3 throws → CycleResult has L1 + L2 results", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockRejectedValueOnce(new Error("L3 OOM"));

            const result = await runCycle(posts, config, deps);

            expect(result.success).toBe(false);
            expect(result.failedStage).toBe("l3");
            expect(result.l1Result).not.toBeNull();
            expect(result.l2Result).not.toBeNull();
            expect(result.l3Result).toBeNull();
            expect(result.error).toBe("L3 OOM");
        });

        it("Test 17: L1 throws → CycleResult has no results", async () => {
            const posts = [makePost({ id: "p1" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockRejectedValueOnce(new Error("L1 burst"));

            const result = await runCycle(posts, config, deps);

            expect(result.success).toBe(false);
            expect(result.failedStage).toBe("l1");
            expect(result.l1Result).toBeNull();
            expect(result.l2Result).toBeNull();
            expect(result.l3Result).toBeNull();
        });
    });

    // ── Poison Pill (Tests 18-20) ─────────────────────────

    describe("Poison Pill Detection", () => {
        it("Test 18: Post with failure_count >= max marked as failed_permanently", async () => {
            const posts = [makePost({ id: "poison-1" })];
            const config = makeConfig({ maxFailuresBeforePermanent: 3 });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));

            // L2 returns 1 failed post
            vi.mocked(processL2).mockResolvedValueOnce(
                mockL2Result([], [], posts),
            );

            // Mock getFilterResult to return high failure_count
            mockDb.getFilterResult.mockReturnValueOnce({
                post_id: "poison-1",
                cycle_id: "cycle-test-001",
                l1_passed: 1,
                l1_reason: null,
                l2_category: null,
                l2_sentiment: null,
                l2_confidence: null,
                l3_relevance: null,
                l3_summary: null,
                l3_reason: null,
                final_status: "unprocessed",
                failure_count: 3,
            } as FilterResult);

            // L3 gets no input (L2 had no passed), return empty
            vi.mocked(processL3).mockResolvedValueOnce(mockL3Result([]));

            const result = await runCycle(posts, config, deps);

            expect(mockDb.updateFilterResult).toHaveBeenCalledWith("poison-1", {
                final_status: "failed_permanently",
            });
            expect(result.poisonPillCount).toBe(1);
        });

        it("Test 19: Post with failure_count < max NOT permanently failed", async () => {
            const posts = [makePost({ id: "retry-ok" })];
            const config = makeConfig({ maxFailuresBeforePermanent: 3 });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(
                mockL2Result([], [], posts),
            );

            mockDb.getFilterResult.mockReturnValueOnce({
                post_id: "retry-ok",
                failure_count: 2,
            } as FilterResult);

            vi.mocked(processL3).mockResolvedValueOnce(mockL3Result([]));

            const result = await runCycle(posts, config, deps);

            // Should NOT be called with failed_permanently
            const permanentCalls = mockDb.updateFilterResult.mock.calls.filter(
                (call: unknown[]) => (call[1] as Record<string, string>)?.final_status === "failed_permanently",
            );
            expect(permanentCalls.length).toBe(0);
            expect(result.poisonPillCount).toBe(0);
        });

        it("Test 20: Poison pill from L3 failure detected", async () => {
            const posts = [makePost({ id: "l3-poison" })];
            const config = makeConfig({ maxFailuresBeforePermanent: 3 });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));

            // L3 fails this post
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result(
                    [],
                    [],
                    [{ post: posts[0], l2Output: makeL2Output() }],
                ),
            );

            mockDb.getFilterResult.mockReturnValueOnce({
                post_id: "l3-poison",
                failure_count: 5,
            } as FilterResult);

            const result = await runCycle(posts, config, deps);

            expect(mockDb.updateFilterResult).toHaveBeenCalledWith("l3-poison", {
                final_status: "failed_permanently",
            });
            expect(result.poisonPillCount).toBe(1);
        });
    });

    // ── Metrics (Test 21) ─────────────────────────────────

    describe("Metrics", () => {
        it("Test 21: insertCycleMetrics called with correct values", async () => {
            const posts = [makePost({ id: "m1" }), makePost({ id: "m2" })];
            const config = makeConfig();

            vi.mocked(filterL1).mockResolvedValueOnce(
                mockL1Result(posts, []),
            );
            vi.mocked(processL2).mockResolvedValueOnce(
                mockL2Result(posts, []),
            );
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result(
                    posts.map((p) => ({ post: p, l2Output: makeL2Output() })),
                ),
            );

            await runCycle(posts, config, deps);

            expect(mockDb.insertCycleMetrics).toHaveBeenCalledTimes(1);
            const metrics = mockDb.insertCycleMetrics.mock.calls[0][0];
            expect(metrics.cycle_id).toBe("cycle-test-001");
            expect(metrics.total_scraped).toBe(2);
            expect(metrics.passed_l1).toBe(2);
            expect(metrics.passed_l2).toBe(2);
            expect(metrics.final_shown).toBe(2);
        });
    });

    // ── buildPipelineConfig (Tests 22-24) ─────────────────

    describe("buildPipelineConfig", () => {
        const operatorConfig = {
            security: {
                network_mode: "local_only" as const,
                allowed_endpoints: [],
            },
            models: {
                l2: "llama3.2:3b",
                l3: "llama3.1:8b",
                l3_validator: null,
                embedding: "nomic-embed-text",
            },
            dashboard: {
                bind_address: "127.0.0.1" as const,
                port: 3847,
            },
            storage: { db_path: "data/openalter.db" },
            performance: { llm_concurrency: 1 },
            ollama: {
                base_url: "http://127.0.0.1:11434",
                timeout_chat_ms: 30000,
                timeout_embed_ms: 10000,
            },
        } as OperatorConfig;

        const filtersConfig = {
            layer1: {
                muted_accounts: ["spammer"],
                muted_keywords: ["spam"],
                dedup_window_hours: 48,
                dedup_threshold: 0.95,
                dedup_window_days: 7,
                language_detection: true,
                allowed_languages: ["cs", "en"],
            },
            layer2: {
                categories: { filter_out: ["spam"], pass_through: ["zprava"] },
                model: "llama3.2:3b",
                threshold: 0.5,
                truncate_limit: 2000,
                max_output_tokens: 256,
            },
            layer3: {
                interests: {
                    tech: { description: "Tech", weight: 0.8, keywords: ["AI"] },
                },
                relevance_threshold: 0.3,
                model: "llama3.1:8b",
                rag_top_k: 5,
                rag_token_budget: 800,
                truncate_limit: 8000,
                max_output_tokens: 512,
            },
        } as FiltersConfig;

        it("Test 22: Maps all fields correctly", () => {
            const result = buildPipelineConfig(
                operatorConfig,
                filtersConfig,
                "cycle-42",
                true,
            );

            // L1
            expect(result.l1.mutedAccounts).toEqual(["spammer"]);
            expect(result.l1.mutedKeywords).toEqual(["spam"]);
            expect(result.l1.dedupThreshold).toBe(0.95);
            expect(result.l1.dedupWindowDays).toBe(7);
            expect(result.l1.languageDetection).toBe(true);
            expect(result.l1.allowedLanguages).toEqual(["cs", "en"]);
            expect(result.l1.embeddingModel).toBe("nomic-embed-text");

            // L2
            expect(result.l2.model).toBe("llama3.2:3b");
            expect(result.l2.truncateLimit).toBe(2000);
            expect(result.l2.maxOutputTokens).toBe(256);
            expect(result.l2.maxRetries).toBe(2);
            expect(result.l2.useStructuredOutputs).toBe(true);
            expect(result.l2.cycleId).toBe("cycle-42");

            // L3
            expect(result.l3.model).toBe("llama3.1:8b");
            expect(result.l3.truncateLimit).toBe(8000);
            expect(result.l3.maxOutputTokens).toBe(512);
            expect(result.l3.maxRetries).toBe(2);
            expect(result.l3.relevanceThreshold).toBe(0.3);
            expect(result.l3.cycleId).toBe("cycle-42");

            // Top-level
            expect(result.interests).toEqual(filtersConfig.layer3.interests);
            expect(result.modelSwapDelayMs).toBe(2000);
            expect(result.maxFailuresBeforePermanent).toBe(3);
            expect(result.cycleId).toBe("cycle-42");
        });

        it("Test 23: useStructuredOutputs=false passed through", () => {
            const result = buildPipelineConfig(
                operatorConfig,
                filtersConfig,
                "cycle-43",
                false,
            );

            expect(result.l2.useStructuredOutputs).toBe(false);
            expect(result.l3.useStructuredOutputs).toBe(false);
        });

        it("Test 24: cycleId propagated to l2 and l3 configs", () => {
            const result = buildPipelineConfig(
                operatorConfig,
                filtersConfig,
                "special-cycle",
                true,
            );

            expect(result.cycleId).toBe("special-cycle");
            expect(result.l2.cycleId).toBe("special-cycle");
            expect(result.l3.cycleId).toBe("special-cycle");
        });
    });

    // ── runCycle Never Throws (Test 25) ───────────────────

    describe("Error Resilience", () => {
        it("Test 25: runCycle NEVER throws — always returns CycleResult", async () => {
            const posts = [makePost({ id: "error-test" })];
            const config = makeConfig();

            // Make everything fail
            vi.mocked(filterL1).mockRejectedValueOnce(new Error("catastrophe"));

            // This must NOT throw
            const result = await runCycle(posts, config, deps);

            expect(result).toBeDefined();
            expect(result.success).toBe(false);
            expect(result.error).toBe("catastrophe");
        });

        it("Test 26: Partial metrics written even on failure", async () => {
            const posts = [makePost({ id: "partial" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockRejectedValueOnce(new Error("L2 boom"));

            await runCycle(posts, config, deps);

            // insertCycleMetrics should still be called (partial)
            expect(mockDb.insertCycleMetrics).toHaveBeenCalled();
        });

        it("Test 27: Metrics insert failure does not prevent CycleResult", async () => {
            const posts = [makePost({ id: "double-fail" })];
            const config = makeConfig();
            vi.mocked(filterL1).mockRejectedValueOnce(new Error("L1 fail"));

            // Make metrics insert also fail
            mockDb.insertCycleMetrics.mockImplementationOnce(() => {
                throw new Error("DB write fail");
            });

            const result = await runCycle(posts, config, deps);

            // Still returns CycleResult despite double failure
            expect(result).toBeDefined();
            expect(result.success).toBe(false);
            expect(result.error).toBe("L1 fail");
        });
    });

    // ── Anomaly Detection Integration (Tests 28-32) ───────

    describe("Anomaly Detection Integration", () => {
        it("Test 28: detectAnomalies called after insertCycleMetrics", async () => {
            const posts = [makePost({ id: "a1" })];
            const config = makeConfig();

            const callOrder: string[] = [];
            mockDb.insertCycleMetrics.mockImplementation(() => {
                callOrder.push("insertCycleMetrics");
            });
            vi.mocked(detectAnomalies).mockImplementation(() => {
                callOrder.push("detectAnomalies");
                return [];
            });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            await runCycle(posts, config, deps);

            const metricsIdx = callOrder.indexOf("insertCycleMetrics");
            const anomalyIdx = callOrder.indexOf("detectAnomalies");
            expect(metricsIdx).not.toBe(-1);
            expect(anomalyIdx).not.toBe(-1);
            expect(metricsIdx).toBeLessThan(anomalyIdx);
        });

        it("Test 29: Detected anomalies logged via AuditLogger", async () => {
            const posts = [makePost({ id: "a2" })];
            const config = makeConfig();

            const mockAnomaly: Anomaly = {
                type: "shown_spike",
                severity: "high",
                currentValue: 0.8,
                historicalMean: 0.15,
                historicalStdDev: 0.05,
                message: "Shown rate 80.0% exceeds historical mean 15.0% + 2σ",
            };
            vi.mocked(detectAnomalies).mockReturnValueOnce([mockAnomaly]);

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            await runCycle(posts, config, deps);

            expect(mockAuditLogger.log).toHaveBeenCalledWith(
                "system",
                "anomaly_detected",
                config.cycleId,
                expect.objectContaining({
                    type: "shown_spike",
                    severity: "high",
                }),
            );
        });

        it("Test 30: CycleResult.anomalies populated with detected anomalies", async () => {
            const posts = [makePost({ id: "a3" })];
            const config = makeConfig();

            const mockAnomaly: Anomaly = {
                type: "shown_spike",
                severity: "high",
                currentValue: 0.8,
                historicalMean: 0.15,
                historicalStdDev: 0.05,
                message: "Shown rate 80.0% exceeds mean",
            };
            vi.mocked(detectAnomalies).mockReturnValueOnce([mockAnomaly]);

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            const result = await runCycle(posts, config, deps);
            expect(result.anomalies).toHaveLength(1);
            expect(result.anomalies[0].type).toBe("shown_spike");
        });

        it("Test 31: Anomaly detection failure → cycle still succeeds", async () => {
            const posts = [makePost({ id: "a4" })];
            const config = makeConfig();

            vi.mocked(detectAnomalies).mockImplementationOnce(() => {
                throw new Error("unexpected NaN");
            });

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result(posts, []));
            vi.mocked(processL2).mockResolvedValueOnce(mockL2Result(posts, []));
            vi.mocked(processL3).mockResolvedValueOnce(
                mockL3Result([{ post: posts[0], l2Output: makeL2Output() }]),
            );

            const result = await runCycle(posts, config, deps);
            expect(result.success).toBe(true);
            expect(result.anomalies).toEqual([]);
        });

        it("Test 32: Early exit (no L1 passed) → anomalies = []", async () => {
            const posts = [makePost({ id: "a5" })];
            const config = makeConfig();

            vi.mocked(filterL1).mockResolvedValueOnce(mockL1Result([], posts));

            const result = await runCycle(posts, config, deps);
            expect(result.success).toBe(true);
            expect(result.anomalies).toEqual([]);
            expect(vi.mocked(detectAnomalies)).not.toHaveBeenCalled();
        });
    });
});
