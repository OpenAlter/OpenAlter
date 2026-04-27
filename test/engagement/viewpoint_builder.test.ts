// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Viewpoint Builder Tests
 * Tests: 4 (#1–#4)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildViewpoint } from "../../src/engagement/viewpoint_builder.js";
import type { ViewpointInput } from "../../src/engagement/viewpoint_builder.js";
import type { OllamaClient } from "../../src/llm/ollama_client.js";

// ── Mock OllamaClient ─────────────────────────────────────────

function makeMockOllama() {
    return {
        chat: vi.fn(),
        embed: vi.fn(),
        unloadModel: vi.fn(),
        healthCheck: vi.fn(),
        isModelLoaded: vi.fn(),
    } as unknown as OllamaClient;
}

function makeInput(overrides?: Partial<ViewpointInput>): ViewpointInput {
    return {
        postText: "AI regulation is getting more strict in the EU.",
        postAuthor: "techreporter",
        topComments: [
            { author: "userA", text: "About time!", likes: 10 },
        ],
        operatorValues: ["epistemic rigor", "evidence-based reasoning"],
        communicationStyle: "analytical and precise",
        ...overrides,
    };
}

// ── Tests ─────────────────────────────────────────────────────

describe("Shell 13 M3: buildViewpoint", () => {
    let ollama: ReturnType<typeof makeMockOllama>;

    beforeEach(() => {
        ollama = makeMockOllama();
    });

    // Test #1: valid JSON response
    it("returns ViewpointOutput on valid JSON with confidence >= 0.5", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: {
                role: "assistant",
                content: JSON.stringify({
                    topic: "AI regulation",
                    viewpoint: "The operator believes careful regulation is needed.",
                    confidence: 0.8,
                }),
            },
            done: true,
            total_duration: 1000,
            eval_count: 50,
            prompt_eval_count: 100,
        });

        const result = await buildViewpoint(makeInput(), ollama, "test-model");
        expect(result).not.toBeNull();
        expect(result?.topic).toBe("AI regulation");
        expect(result?.viewpoint).toContain("regulation");
        expect(result?.confidence).toBe(0.8);
    });

    // Test #2: invalid JSON → null
    it("returns null on invalid JSON response", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: { role: "assistant", content: "not valid json at all" },
            done: true,
            total_duration: 1000,
            eval_count: 10,
            prompt_eval_count: 100,
        });

        const result = await buildViewpoint(makeInput(), ollama, "test-model");
        expect(result).toBeNull();
    });

    // Test #3: confidence < 0.5 → null
    it("returns null when confidence < 0.5", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: {
                role: "assistant",
                content: JSON.stringify({
                    topic: "topic",
                    viewpoint: "viewpoint text",
                    confidence: 0.3,
                }),
            },
            done: true,
            total_duration: 1000,
            eval_count: 30,
            prompt_eval_count: 100,
        });

        const result = await buildViewpoint(makeInput(), ollama, "test-model");
        expect(result).toBeNull();
    });

    // Test #4: prompt contains operator values
    it("includes operator values in system prompt", async () => {
        vi.mocked(ollama.chat).mockImplementationOnce(async (params) => {
            // Capture the system message
            const systemMsg = params.messages.find((m) => m.role === "system");
            expect(systemMsg?.content).toContain("value_marker_xyz");
            return {
                message: {
                    role: "assistant" as const,
                    content: JSON.stringify({
                        topic: "t",
                        viewpoint: "v",
                        confidence: 0.9,
                    }),
                },
                done: true,
                total_duration: 1000,
                eval_count: 20,
                prompt_eval_count: 100,
            };
        });

        const input = makeInput({ operatorValues: ["value_marker_xyz"] });
        await buildViewpoint(input, ollama, "test-model");
    });
});
