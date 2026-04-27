// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — pipeline/dry_run unit tests.
 *
 * Covers the per-layer decision logic in runDryRun without hitting a real
 * Ollama. The ollama client is a stub that returns canned chat responses
 * wired to the content of each call.
 */

import { describe, it, expect, vi } from "vitest";
import { runDryRun } from "../../src/pipeline/dry_run.js";
import { DEFAULT_FILTERS_CONFIG, DEFAULT_OPERATOR_CONFIG } from "../../src/config/defaults.js";
import type { OllamaClient } from "../../src/llm/ollama_client.js";
import type { FiltersConfig } from "../../src/config/schemas.js";

function makeOllama(replies: string[]): OllamaClient {
    // One reply per chat() call, in order. Matches the L2-then-L3 sequence.
    let i = 0;
    return {
        chat: vi.fn(async () => ({
            message: { role: "assistant", content: replies[i++] ?? "" },
        })),
    } as unknown as OllamaClient;
}

const op = structuredClone(DEFAULT_OPERATOR_CONFIG);

function baseFilters(): FiltersConfig {
    const f = structuredClone(DEFAULT_FILTERS_CONFIG);
    f.layer1.allowed_languages = ["en"];
    f.layer3.relevance_threshold = 0.3;
    f.layer3.interests = {
        topic: { description: "general interests", weight: 0.5, keywords: ["foo"] },
    };
    return f;
}

describe("runDryRun", () => {
    it("blocklist account → dropped_l1 with reason", async () => {
        const filters = baseFilters();
        filters.layer1.muted_accounts = ["@bad_actor"];
        const res = await runDryRun(
            { text: "hi", author: "@bad_actor" },
            op,
            filters,
            { ollama: makeOllama([]) },
        );
        expect(res.verdict).toBe("dropped_l1");
        expect(res.l1.passed).toBe(false);
        expect(res.l1.reason).toBe("blocklist_account");
        expect(res.l2.attempted).toBe(false);
    });

    it("blocklist keyword → dropped_l1", async () => {
        const filters = baseFilters();
        filters.layer1.muted_keywords = ["giveaway"];
        const res = await runDryRun(
            { text: "huge giveaway right now" },
            op,
            filters,
            { ollama: makeOllama([]) },
        );
        expect(res.verdict).toBe("dropped_l1");
        expect(res.l1.reason).toBe("blocklist_keyword");
    });

    it("language not allowed → dropped_l1", async () => {
        const filters = baseFilters();
        filters.layer1.allowed_languages = ["cs"]; // only Czech allowed
        const res = await runDryRun(
            { text: "English sentence", lang: "en" },
            op,
            filters,
            { ollama: makeOllama([]) },
        );
        expect(res.verdict).toBe("dropped_l1");
        expect(res.l1.reason).toBe("language");
    });

    it("L2 filter-out category → dropped_l2, no L3", async () => {
        const filters = baseFilters();
        const l2 = JSON.stringify({
            category: "reklama",
            sentiment: 0,
            confidence: 0.9,
            reasoning: "promo",
        });
        const ollama = makeOllama([l2]);
        const res = await runDryRun(
            { text: "buy now, 50% off", lang: "en" },
            op,
            filters,
            { ollama },
        );
        expect(res.verdict).toBe("dropped_l2");
        expect(res.l2.attempted).toBe(true);
        expect(res.l2.passed).toBe(false);
        expect(res.l2.category).toBe("reklama");
        expect(res.l3.attempted).toBe(false);
        expect(ollama.chat).toHaveBeenCalledTimes(1);
    });

    it("L3 relevance ≥ threshold → shown", async () => {
        const filters = baseFilters();
        const l2 = JSON.stringify({ category: "analyza", sentiment: 0.2, confidence: 0.85, reasoning: "" });
        const l3 = JSON.stringify({
            relevance: 0.7,
            summary: "relevant post",
            reason: "matches topic",
            interests: ["topic"],
        });
        const res = await runDryRun(
            { text: "deep dive into foo ecosystem", lang: "en" },
            op,
            baseFilters(),
            { ollama: makeOllama([l2, l3]) },
        );
        expect(res.verdict).toBe("shown");
        expect(res.l3.scored).toBe(true);
        expect(res.l3.relevance).toBe(0.7);
        expect(res.l3.ragSkipped).toBe(true);
        void filters;
    });

    it("L3 relevance < threshold → quarantined", async () => {
        const filters = baseFilters();
        filters.layer3.relevance_threshold = 0.8;
        const l2 = JSON.stringify({ category: "analyza", sentiment: 0.2, confidence: 0.85, reasoning: "" });
        const l3 = JSON.stringify({
            relevance: 0.4,
            summary: "mildly relevant",
            reason: "weak match",
            interests: [],
        });
        const res = await runDryRun(
            { text: "some post", lang: "en" },
            op,
            filters,
            { ollama: makeOllama([l2, l3]) },
        );
        expect(res.verdict).toBe("quarantined");
        expect(res.l3.relevance).toBe(0.4);
    });

    it("L2 validator reject → errored, no L3 attempt", async () => {
        const res = await runDryRun(
            { text: "x", lang: "en" },
            op,
            baseFilters(),
            { ollama: makeOllama(["not-json-at-all"]) },
        );
        expect(res.verdict).toBe("errored");
        expect(res.l2.attempted).toBe(true);
        expect(res.l2.passed).toBe(false);
        expect(res.l2.error).toBeTruthy();
        expect(res.l3.attempted).toBe(false);
    });
});
