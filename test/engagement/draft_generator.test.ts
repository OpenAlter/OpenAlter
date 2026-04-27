// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Draft Generator Tests
 * Tests: 3 (#5–#7)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateDraft } from "../../src/engagement/draft_generator.js";
import type { DraftInput } from "../../src/engagement/draft_generator.js";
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

function makeInput(overrides?: Partial<DraftInput>): DraftInput {
    return {
        postText: "AI regulation is getting more strict.",
        postAuthor: "techreporter",
        viewpoint: {
            topic: "AI regulation",
            viewpoint: "Careful regulation benefits everyone.",
            confidence: 0.85,
        },
        topComments: [{ author: "userA", text: "Great point!" }],
        communicationStyle: "analytical and precise",
        ...overrides,
    };
}

// ── Tests ─────────────────────────────────────────────────────

describe("Shell 13 M3: generateDraft", () => {
    let ollama: ReturnType<typeof makeMockOllama>;

    beforeEach(() => {
        ollama = makeMockOllama();
    });

    // Test #5: valid draft <= 280 chars
    it("returns DraftOutput on valid response <= 280 chars", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: {
                role: "assistant",
                content: "This is a perfectly fine reply.",
            },
            done: true,
            total_duration: 1000,
            eval_count: 10,
            prompt_eval_count: 50,
        });

        const result = await generateDraft(makeInput(), ollama, "test-model");
        expect(result).not.toBeNull();
        expect(result?.draft).toBe("This is a perfectly fine reply.");
        expect(result?.reasoning).toContain("regulation");
    });

    // Test #6: draft > 280 chars → null
    it("returns null when draft exceeds 280 characters", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: {
                role: "assistant",
                content: "x".repeat(281),
            },
            done: true,
            total_duration: 1000,
            eval_count: 100,
            prompt_eval_count: 50,
        });

        const result = await generateDraft(makeInput(), ollama, "test-model");
        expect(result).toBeNull();
    });

    // Test #7: draft with URL → null (W4)
    it("returns null when draft contains URL (W4)", async () => {
        vi.mocked(ollama.chat).mockResolvedValueOnce({
            message: {
                role: "assistant",
                content: "Check this out https://example.com/link",
            },
            done: true,
            total_duration: 1000,
            eval_count: 10,
            prompt_eval_count: 50,
        });

        const result = await generateDraft(makeInput(), ollama, "test-model");
        expect(result).toBeNull();
    });
});
