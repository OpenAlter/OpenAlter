// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 9 Module 2 — Dissenting View Generator Tests (14 tests)
 *
 * Unit tests for generateDissentingView() with mock OllamaClient.
 * Tests cover: trigger logic, model selection, post-processing overrides,
 * checklist structure, values integration, error handling.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
    generateDissentingView,
    shouldGenerateDissentingView,
    postProcessDissentingView,
    type DissentingViewConfig,
    type DissentingViewOutput,
} from "../../src/pipeline/dissenting_view.js";
import type { OllamaChatRequest, OllamaChatResponse } from "../../src/llm/ollama_client.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { CrossValidationResult } from "../../src/types/cross-validation.js";

// ═══════════════════════════════════════════════════════════════
// Mock Factories
// ═══════════════════════════════════════════════════════════════

function samplePost(id = "dv-post-1"): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "A claim about economic growth causing reduced inequality." },
        media: undefined,
        metrics: { likes: 5, reposts: 1, replies: 0 },
        timestamps: {
            created: "2026-01-15T10:00:00.000Z",
            scraped: "2026-01-15T10:05:00.000Z",
        },
        raw_url: "https://twitter.com/testuser/status/456",
    };
}

function defaultConfig(overrides: Partial<DissentingViewConfig> = {}): DissentingViewConfig {
    return {
        primaryModel: "llama3.1:8b",
        validatorModel: "phi3:mini",
        maxOutputTokens: 512,
        valuesFragment: "",
        ...overrides,
    };
}

function primaryAnalysis(relevance = 0.85) {
    return {
        relevance,
        summary: "Post discusses economic growth trends",
        reason: "Relevant to operator interest in economics",
    };
}

function makeCVResult(overrides: Partial<CrossValidationResult> = {}): CrossValidationResult {
    return {
        performed: true,
        skipReason: null,
        primaryResult: { model: "llama3.1:8b", relevance: 0.85, summary: "s", reason: "r", tokenUsage: { prompt: 100, completion: 50 } },
        validatorResult: { model: "phi3:mini", relevance: 0.3, summary: "s", reason: "r", tokenUsage: { prompt: 100, completion: 50 } },
        agreement: false,
        delta: 0.55,
        finalRelevance: 0.85,
        finalSummary: "s",
        finalReason: "r",
        disagreementFlag: true,
        ...overrides,
    };
}

function makeValidDissentingResponse(): OllamaChatResponse {
    const output = {
        checks: [
            { id: "CAUSALITY", name: "Causality", applicable: true, finding: "Conflates correlation of growth with causation of inequality reduction" },
            { id: "SOURCES", name: "Sources", applicable: false, finding: null },
            { id: "SAMPLE_SIZE", name: "Sample Size", applicable: true, finding: "Based on single country data" },
            { id: "COUNTEREXAMPLE", name: "Counterexample", applicable: false, finding: null },
            { id: "MISSING_CONTEXT", name: "Missing Context", applicable: true, finding: "Omits distributional effects" },
            { id: "CHERRY_PICKING", name: "Cherry Picking", applicable: false, finding: null },
            { id: "TEMPORAL_RELEVANCE", name: "Temporal Relevance", applicable: false, finding: null },
        ],
        has_alternative: true,
        alternative_interpretation: "Economic growth may increase inequality depending on policy framework",
        confidence_in_alternative: 0.7,
    };

    return {
        message: { role: "assistant", content: JSON.stringify(output) },
        done: true,
        total_duration: 2000000,
        eval_count: 80,
        prompt_eval_count: 300,
    };
}

function makeNoFindingsResponse(): OllamaChatResponse {
    const output = {
        checks: [
            { id: "CAUSALITY", name: "Causality", applicable: false, finding: null },
            { id: "SOURCES", name: "Sources", applicable: false, finding: null },
            { id: "SAMPLE_SIZE", name: "Sample Size", applicable: false, finding: null },
            { id: "COUNTEREXAMPLE", name: "Counterexample", applicable: false, finding: null },
            { id: "MISSING_CONTEXT", name: "Missing Context", applicable: false, finding: null },
            { id: "CHERRY_PICKING", name: "Cherry Picking", applicable: false, finding: null },
            { id: "TEMPORAL_RELEVANCE", name: "Temporal Relevance", applicable: false, finding: null },
        ],
        has_alternative: true, // model says yes, but post-processing should override to false
        alternative_interpretation: "Some alternative",
        confidence_in_alternative: 0.5,
    };

    return {
        message: { role: "assistant", content: JSON.stringify(output) },
        done: true,
        total_duration: 1000000,
        eval_count: 50,
        prompt_eval_count: 200,
    };
}

function mockOllama(responseOrFn: OllamaChatResponse | Error | ((req: OllamaChatRequest) => Promise<OllamaChatResponse>)) {
    const chatCalls: OllamaChatRequest[] = [];

    const chat = vi.fn(async (req: OllamaChatRequest): Promise<OllamaChatResponse> => {
        chatCalls.push(req);
        if (typeof responseOrFn === "function") return responseOrFn(req);
        if (responseOrFn instanceof Error) throw responseOrFn;
        return responseOrFn;
    });

    return {
        chat,
        chatCalls,
        unloadModel: vi.fn(),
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

describe("Shell 9 Module 2 — Dissenting View Generator", () => {

    // ── Test 1: Disagreement → dissenting view generated (always) ──

    it("#1: disagreement → dissenting view always generated", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();
        const cv = makeCVResult({ disagreementFlag: true });

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.85), cv,
            defaultConfig(), ollama, audit,
        );

        expect(result).not.toBeNull();
        expect(result!.trigger_reason).toBe("disagreement");
        expect(result!.checks).toHaveLength(7);
    });

    // ── Test 2: Relevance > 0.8 → generated ──

    it("#2: relevance > 0.8 → dissenting view generated", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null, // CV off
            defaultConfig(), ollama, audit,
        );

        expect(result).not.toBeNull();
        expect(result!.trigger_reason).toBe("high_relevance");
    });

    // ── Test 3: Relevance < 0.4 → NOT generated ──

    it("#3: relevance < 0.4 → NOT generated", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.2), null,
            defaultConfig(), ollama, audit,
        );

        expect(result).toBeNull();
        expect(ollama.chat).not.toHaveBeenCalled();
    });

    // ── Test 4: Post-process: applicable_count=0 → has_alternative=false ──

    it("#4: post-process override: applicable_count=0 → has_alternative=false", () => {
        const raw = {
            checks: [
                { id: "CAUSALITY", name: "Causality", applicable: false, finding: null },
                { id: "SOURCES", name: "Sources", applicable: false, finding: null },
                { id: "SAMPLE_SIZE", name: "Sample Size", applicable: false, finding: null },
                { id: "COUNTEREXAMPLE", name: "Counterexample", applicable: false, finding: null },
                { id: "MISSING_CONTEXT", name: "Missing Context", applicable: false, finding: null },
                { id: "CHERRY_PICKING", name: "Cherry Picking", applicable: false, finding: null },
                { id: "TEMPORAL_RELEVANCE", name: "Temporal Relevance", applicable: false, finding: null },
            ],
            has_alternative: true, // model says yes...
            alternative_interpretation: "Some alternative",
            confidence_in_alternative: 0.5,
        };

        const result = postProcessDissentingView(raw, "llama3.1:8b", "high_relevance");

        expect(result.applicable_count).toBe(0);
        expect(result.has_alternative).toBe(false); // ...but overridden to false
    });

    // ── Test 5: Post-process: findings exist + model says no → has_alternative=true ──

    it("#5: post-process override: findings exist + model says no → has_alternative=true", () => {
        const raw = {
            checks: [
                { id: "CAUSALITY", name: "Causality", applicable: true, finding: "Confuses correlation" },
                { id: "SOURCES", name: "Sources", applicable: false, finding: null },
                { id: "SAMPLE_SIZE", name: "Sample Size", applicable: false, finding: null },
                { id: "COUNTEREXAMPLE", name: "Counterexample", applicable: false, finding: null },
                { id: "MISSING_CONTEXT", name: "Missing Context", applicable: false, finding: null },
                { id: "CHERRY_PICKING", name: "Cherry Picking", applicable: false, finding: null },
                { id: "TEMPORAL_RELEVANCE", name: "Temporal Relevance", applicable: false, finding: null },
            ],
            has_alternative: false, // model says no...
            alternative_interpretation: null,
            confidence_in_alternative: null,
        };

        const result = postProcessDissentingView(raw, "llama3.1:8b", "high_relevance");

        expect(result.applicable_count).toBe(1);
        expect(result.has_alternative).toBe(true); // ...but overridden to true
    });

    // ── Test 6: Checklist output has 7 checks with id, name, applicable, finding ──

    it("#6: checklist output has 7 checks with correct structure", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null,
            defaultConfig(), ollama, audit,
        );

        expect(result).not.toBeNull();
        expect(result!.checks).toHaveLength(7);
        for (const check of result!.checks) {
            expect(check).toHaveProperty("id");
            expect(check).toHaveProperty("name");
            expect(check).toHaveProperty("applicable");
            expect(check).toHaveProperty("finding");
            expect(typeof check.id).toBe("string");
            expect(typeof check.name).toBe("string");
            expect(typeof check.applicable).toBe("boolean");
        }
    });

    // ── Test 7: Disagreement → validator model used ──

    it("#7: disagreement → validator model used", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();
        const cv = makeCVResult({ disagreementFlag: true });

        await generateDissentingView(
            samplePost(), primaryAnalysis(0.85), cv,
            defaultConfig(), ollama, audit,
        );

        expect(ollama.chatCalls[0].model).toBe("phi3:mini"); // validator model
    });

    // ── Test 8: Agreement + high relevance → primary model used ──

    it("#8: agreement + high relevance → primary model used", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();
        const cv = makeCVResult({
            agreement: true,
            disagreementFlag: false,
            delta: 0.05,
        });

        await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), cv,
            defaultConfig(), ollama, audit,
        );

        expect(ollama.chatCalls[0].model).toBe("llama3.1:8b"); // primary model
    });

    // ── Test 9: CV off + high relevance → primary model used ──

    it("#9: CV off + high relevance → primary model used", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null, // no CV
            defaultConfig(), ollama, audit,
        );

        expect(ollama.chatCalls[0].model).toBe("llama3.1:8b");
    });

    // ── Test 10: alternative_interpretation generated from findings ──

    it("#10: alternative_interpretation present when has_alternative=true", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null,
            defaultConfig(), ollama, audit,
        );

        expect(result).not.toBeNull();
        expect(result!.has_alternative).toBe(true);
        expect(result!.alternative_interpretation).toBeTruthy();
        expect(typeof result!.alternative_interpretation).toBe("string");
    });

    // ── Test 11: Invalid JSON → graceful fallback (returns null) ──

    it("#11: invalid JSON output → graceful fallback (returns null)", async () => {
        const badResponse: OllamaChatResponse = {
            message: { role: "assistant", content: "NOT JSON AT ALL {{{" },
            done: true,
            total_duration: 1000,
            eval_count: 10,
            prompt_eval_count: 100,
        };
        const ollama = mockOllama(badResponse);
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null,
            defaultConfig(), ollama, audit,
        );

        expect(result).toBeNull();
        // Error logged to audit
        expect(audit.log).toHaveBeenCalledWith(
            "system", "dissenting_view_error", "dv-post-1",
            expect.objectContaining({ error: expect.stringContaining("Invalid JSON") }),
        );
    });

    // ── Test 12: Deliberative values injected in prompt ──

    it("#12: deliberative values fragment injected in system prompt", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();
        const valuesFragment = "<deliberative><value>epistemic_humility</value></deliberative>";

        await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null,
            defaultConfig({ valuesFragment }),
            ollama, audit,
        );

        const systemMsg = ollama.chatCalls[0].messages[0];
        expect(systemMsg.content).toContain(valuesFragment);
    });

    // ── Test 13: trigger_reason correctly set per condition ──

    it("#13: trigger_reason correctly set per trigger condition", () => {
        // Disagreement trigger
        const cvDisagree = makeCVResult({ disagreementFlag: true });
        expect(shouldGenerateDissentingView(0.85, cvDisagree)).toBe("disagreement");

        // High relevance trigger (no disagreement)
        const cvAgree = makeCVResult({ disagreementFlag: false, agreement: true });
        expect(shouldGenerateDissentingView(0.9, cvAgree)).toBe("high_relevance");

        // High relevance, no CV
        expect(shouldGenerateDissentingView(0.9, null)).toBe("high_relevance");

        // Low relevance → null (no trigger, even with disagreement)
        expect(shouldGenerateDissentingView(0.2, cvDisagree)).toBeNull();

        // Medium relevance + no disagreement → null
        expect(shouldGenerateDissentingView(0.6, cvAgree)).toBeNull();
    });

    // ── Test 14: confidence between 0.0 and 1.0 ──

    it("#14: confidence_in_alternative clamped between 0.0 and 1.0", async () => {
        const ollama = mockOllama(makeValidDissentingResponse());
        const audit = mockAuditLogger();

        const result = await generateDissentingView(
            samplePost(), primaryAnalysis(0.9), null,
            defaultConfig(), ollama, audit,
        );

        expect(result).not.toBeNull();
        expect(result!.confidence).toBeGreaterThanOrEqual(0);
        expect(result!.confidence).toBeLessThanOrEqual(1);
    });
});
