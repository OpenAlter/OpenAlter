// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 1 — Cross-Validator Tests (14 tests)
 *
 * Unit tests for crossValidate() with mock OllamaClient.
 * Tests cover: agreement, disagreement, sequential/parallel mode,
 * fallback handling, SI-20 enforcement, activation conditions.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { crossValidate } from "../../src/pipeline/cross_validator.js";
import type { OllamaChatRequest, OllamaChatResponse } from "../../src/llm/ollama_client.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { CrossValidationConfig } from "../../src/types/cross-validation.js";

// ═══════════════════════════════════════════════════════════════
// Mock Factories
// ═══════════════════════════════════════════════════════════════

function samplePost(id = "test-post-1"): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content for cross-validation testing purposes here" },
        media: undefined,
        metrics: { likes: 5, reposts: 1, replies: 0 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
    };
}

function sampleL3Request(model = "llama3.1:8b"): OllamaChatRequest {
    return {
        model,
        messages: [
            { role: "system", content: "You are a relevance scoring assistant." },
            { role: "user", content: "<post_content><text>Test content</text></post_content>" },
        ],
        format: "json",
        stream: false as const,
        options: { num_predict: 512 },
    };
}

function defaultConfig(overrides: Partial<CrossValidationConfig> = {}): CrossValidationConfig {
    return {
        enabled: true,
        primaryModel: "llama3.1:8b",
        validatorModel: "phi3:mini",
        disagreementThreshold: 0.3,
        concurrency: 1, // sequential default
        maxOutputTokens: 512,
        truncateLimit: 8000,
        useStructuredOutputs: false,
        ...overrides,
    };
}

function makeL3Response(relevance: number, summary = "A test summary for this post", reason = "Relevant to operator interests"): OllamaChatResponse {
    return {
        message: {
            role: "assistant",
            content: JSON.stringify({ relevance, summary, reason }),
        },
        done: true,
        total_duration: 1000000,
        eval_count: 50,
        prompt_eval_count: 200,
    };
}

function mockOllama(responses: Map<string, OllamaChatResponse | Error> | ((req: OllamaChatRequest) => Promise<OllamaChatResponse>)) {
    const chatCalls: OllamaChatRequest[] = [];
    const unloadCalls: string[] = [];

    const chat = vi.fn(async (req: OllamaChatRequest): Promise<OllamaChatResponse> => {
        chatCalls.push(req);
        if (typeof responses === "function") {
            return responses(req);
        }
        const resp = responses.get(req.model);
        if (resp instanceof Error) throw resp;
        if (!resp) throw new Error(`No mock response for model: ${req.model}`);
        return resp;
    });

    const unloadModel = vi.fn(async (model: string) => {
        unloadCalls.push(model);
    });

    return {
        chat,
        unloadModel,
        chatCalls,
        unloadCalls,
        // Satisfy OllamaClient interface minimally
        healthCheck: vi.fn(),
        isModelLoaded: vi.fn(),
        embed: vi.fn(),
    } as any;
}

function mockAuditLogger() {
    const logs: Array<{ actor: string; action: string; target?: string; metadata?: Record<string, unknown> }> = [];
    return {
        log: vi.fn((actor: string, action: string, target?: string, metadata?: Record<string, unknown>) => {
            logs.push({ actor, action, target, metadata });
        }),
        logs,
    } as any;
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Shell 9 Module 1 — Cross-Validator", () => {
    let post: NormalizedPost;
    let request: OllamaChatRequest;

    beforeEach(() => {
        post = samplePost();
        request = sampleL3Request();
    });

    // ── Test 1: Agreement (delta < threshold) → averaged score ──

    it("#1: agreement (delta < threshold) → averaged score", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.7)],
            ["phi3:mini", makeL3Response(0.8)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(true);
        expect(result.agreement).toBe(true);
        expect(result.delta).toBeCloseTo(0.1);
        expect(result.finalRelevance).toBeCloseTo(0.75); // (0.7 + 0.8) / 2
        expect(result.disagreementFlag).toBe(false);
        expect(result.primaryResult.relevance).toBeCloseTo(0.7);
        expect(result.validatorResult!.relevance).toBeCloseTo(0.8);
    });

    // ── Test 2: Disagreement (delta > threshold) → primary score + flag ──

    it("#2: disagreement (delta > threshold) → primary score + flag", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.8)],
            ["phi3:mini", makeL3Response(0.2)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(true);
        expect(result.agreement).toBe(false);
        expect(result.delta).toBeCloseTo(0.6);
        expect(result.finalRelevance).toBeCloseTo(0.8); // primary authority
        expect(result.disagreementFlag).toBe(true);
    });

    // ── Test 3: Sequential mode — models run one after another ──

    it("#3: sequential mode — models run one after another", async () => {
        const callOrder: string[] = [];
        const ollama = mockOllama(async (req: OllamaChatRequest) => {
            callOrder.push(`chat:${req.model}`);
            return makeL3Response(0.6);
        });
        // Track unload order
        ollama.unloadModel = vi.fn(async (model: string) => {
            callOrder.push(`unload:${model}`);
        });

        const audit = mockAuditLogger();
        await crossValidate(post, request, defaultConfig({ concurrency: 1 }), ollama, audit);

        // Sequential: chat primary → unload primary → chat validator → unload validator
        expect(callOrder).toEqual([
            "chat:llama3.1:8b",
            "unload:llama3.1:8b",
            "chat:phi3:mini",
            "unload:phi3:mini",
        ]);
    });

    // ── Test 4: Parallel mode (concurrency >= 2) ──

    it("#4: parallel mode (concurrency >= 2) — Promise.all", async () => {
        const chatModels: string[] = [];
        const ollama = mockOllama(async (req: OllamaChatRequest) => {
            chatModels.push(req.model);
            return makeL3Response(0.5);
        });
        const audit = mockAuditLogger();

        const result = await crossValidate(
            post, request,
            defaultConfig({ concurrency: 2 }),
            ollama, audit,
        );

        expect(result.performed).toBe(true);
        // Both models should have been called
        expect(chatModels).toContain("llama3.1:8b");
        expect(chatModels).toContain("phi3:mini");
        // In parallel, unloadModel is NOT called (no model swap needed)
        expect(ollama.unloadModel).not.toHaveBeenCalled();
    });

    // ── Test 5: Validator timeout → primary result, performed=false ──

    it("#5: validator timeout → primary result, performed=false", async () => {
        const responses = new Map<string, OllamaChatResponse | Error>([
            ["llama3.1:8b", makeL3Response(0.7)],
            ["phi3:mini", new Error("OllamaClient: request to /api/chat timed out after 30000ms")],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(false);
        expect(result.skipReason).toContain("validator_error");
        expect(result.finalRelevance).toBeCloseTo(0.7);
        expect(result.validatorResult).toBeNull();
        // Audit should log the error
        expect(audit.log).toHaveBeenCalledWith(
            "system",
            "cross_validation_validator_error",
            post.id,
            expect.objectContaining({ mode: "sequential" }),
        );
    });

    // ── Test 6: Validator invalid JSON → primary result, performed=false ──

    it("#6: validator invalid JSON → primary result, performed=false", async () => {
        const badResponse: OllamaChatResponse = {
            message: { role: "assistant", content: "not valid json {{{" },
            done: true,
            total_duration: 1000,
            eval_count: 10,
            prompt_eval_count: 100,
        };
        const responses = new Map<string, OllamaChatResponse | Error>([
            ["llama3.1:8b", makeL3Response(0.6)],
            ["phi3:mini", badResponse],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(false);
        expect(result.skipReason).toContain("validator_error");
        expect(result.finalRelevance).toBeCloseTo(0.6);
    });

    // ── Test 7: Validator unavailable → single-model mode ──

    it("#7: validator unavailable → single-model mode", async () => {
        const responses = new Map<string, OllamaChatResponse | Error>([
            ["llama3.1:8b", makeL3Response(0.5)],
            ["phi3:mini", new Error("OllamaClient: connection to http://127.0.0.1:11434 failed")],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(false);
        expect(result.skipReason).toContain("validator_error");
        expect(result.primaryResult.model).toBe("llama3.1:8b");
        expect(result.finalRelevance).toBeCloseTo(0.5);
    });

    // ── Test 8: SI-20 — both models get identical context ──

    it("#8: SI-20 — both models receive identical context except model name", async () => {
        const capturedRequests: OllamaChatRequest[] = [];
        const ollama = mockOllama(async (req: OllamaChatRequest) => {
            capturedRequests.push(JSON.parse(JSON.stringify(req))); // deep copy
            return makeL3Response(0.6);
        });
        const audit = mockAuditLogger();

        await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(capturedRequests).toHaveLength(2);
        const [primary, validator] = capturedRequests;

        // Model names should differ
        expect(primary.model).toBe("llama3.1:8b");
        expect(validator.model).toBe("phi3:mini");

        // Everything else should be IDENTICAL (SI-20)
        expect(primary.messages).toEqual(validator.messages);
        expect(primary.format).toEqual(validator.format);
        expect(primary.stream).toBe(validator.stream);
        expect(primary.options).toEqual(validator.options);
    });

    // ── Test 9: cross_validation: false → single-model (no validator call) ──

    it("#9: master switch off → single-model, no validator call", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.7)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(
            post, request,
            defaultConfig({ enabled: false }),
            ollama, audit,
        );

        expect(result.performed).toBe(false);
        expect(result.skipReason).toBe("cross_validation_disabled");
        expect(result.finalRelevance).toBeCloseTo(0.7);
        // Only one chat call (primary only)
        expect(ollama.chat).toHaveBeenCalledTimes(1);
    });

    // ── Test 10: validator_model = null → single-model ──

    it("#10: validator_model = null → single-model", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.5)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(
            post, request,
            defaultConfig({ validatorModel: null }),
            ollama, audit,
        );

        expect(result.performed).toBe(false);
        expect(result.skipReason).toBe("no_validator_model");
        expect(ollama.chat).toHaveBeenCalledTimes(1);
    });

    // ── Test 11: validator_model == primary_model → single-model ──

    it("#11: validator_model same as primary → single-model rejection", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.6)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(
            post, request,
            defaultConfig({ validatorModel: "llama3.1:8b" }),
            ollama, audit,
        );

        expect(result.performed).toBe(false);
        expect(result.skipReason).toBe("validator_same_as_primary");
        expect(ollama.chat).toHaveBeenCalledTimes(1);
    });

    // ── Test 12: Disagreement logged to audit with delta ──

    it("#12: disagreement logged to audit with delta and scores", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.9)],
            ["phi3:mini", makeL3Response(0.1)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        await crossValidate(post, request, defaultConfig(), ollama, audit);

        // Find the disagreement audit log
        expect(audit.log).toHaveBeenCalledWith(
            "system",
            "cross_validation_disagreement",
            post.id,
            expect.objectContaining({
                primaryModel: "llama3.1:8b",
                primaryScore: 0.9,
                validatorModel: "phi3:mini",
                validatorScore: 0.1,
                delta: expect.closeTo(0.8, 2),
                threshold: 0.3,
            }),
        );
    });

    // ── Test 13: Agreement result contains both scores ──

    it("#13: agreement result contains both models' scores for transparency", async () => {
        const responses = new Map([
            ["llama3.1:8b", makeL3Response(0.65)],
            ["phi3:mini", makeL3Response(0.7)],
        ]);
        const ollama = mockOllama(responses);
        const audit = mockAuditLogger();

        const result = await crossValidate(post, request, defaultConfig(), ollama, audit);

        expect(result.performed).toBe(true);
        expect(result.agreement).toBe(true);
        // Both results are present
        expect(result.primaryResult).toBeDefined();
        expect(result.primaryResult.model).toBe("llama3.1:8b");
        expect(result.primaryResult.relevance).toBeCloseTo(0.65);
        expect(result.validatorResult).toBeDefined();
        expect(result.validatorResult!.model).toBe("phi3:mini");
        expect(result.validatorResult!.relevance).toBeCloseTo(0.7);
        // Both have summaries
        expect(result.primaryResult.summary).toBeTruthy();
        expect(result.validatorResult!.summary).toBeTruthy();
        // Token usage captured
        expect(result.primaryResult.tokenUsage).toBeDefined();
        expect(result.validatorResult!.tokenUsage).toBeDefined();
    });

    // ── Test 14: Sequential — primary unloaded before validator loads ──

    it("#14: sequential — primary model unloaded before validator inference", async () => {
        const events: string[] = [];
        const ollama = mockOllama(async (req: OllamaChatRequest) => {
            events.push(`inference:${req.model}`);
            return makeL3Response(0.5);
        });
        ollama.unloadModel = vi.fn(async (model: string) => {
            events.push(`unload:${model}`);
        });
        const audit = mockAuditLogger();

        await crossValidate(post, request, defaultConfig({ concurrency: 1 }), ollama, audit);

        // Verify ordering: primary inference → primary unload → validator inference
        const primaryIdx = events.indexOf("inference:llama3.1:8b");
        const unloadPrimaryIdx = events.indexOf("unload:llama3.1:8b");
        const validatorIdx = events.indexOf("inference:phi3:mini");

        expect(primaryIdx).toBeLessThan(unloadPrimaryIdx);
        expect(unloadPrimaryIdx).toBeLessThan(validatorIdx);
    });
});
