// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 5 — Output Validator Tests
 *
 * 20 tests covering Zod schema validation (B1), semantic validation (B2),
 * cross-reference validation (B3), prompt leak detection, and edge cases.
 *
 * All tests are pure function tests — no mocks, no I/O.
 */

import { describe, it, expect } from "vitest";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import {
    validateL2Output,
    validateL3Output,
    parseAndValidate,
    L2OutputSchema,
    L3OutputSchema,
} from "../../src/llm/output_validator.js";

// ═══════════════════════════════════════════════════════════════
// Test Fixtures
// ═══════════════════════════════════════════════════════════════

function makePost(overrides: Partial<NormalizedPost> = {}): NormalizedPost {
    return {
        id: "test-post-1",
        platform: "twitter",
        author: { handle: "@testuser", displayName: "Test User" },
        content: { text: "This is a test post about artificial intelligence and machine learning trends." },
        metrics: { likes: 42, reposts: 10, replies: 5 },
        timestamps: {
            created: "2026-02-18T12:00:00Z",
            scraped: "2026-02-18T12:01:00Z",
        },
        raw_url: "https://twitter.com/testuser/status/123",
        ...overrides,
    };
}

function validL2Json(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        category: "zprava",
        sentiment: 0.3,
        confidence: 0.8,
        ...overrides,
    });
}

function validL3Json(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        relevance: 0.7,
        summary: "A post about AI and ML trends in the technology industry.",
        reason: "Relevant because it discusses artificial intelligence developments.",
        ...overrides,
    });
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("OutputValidator", () => {
    // Test #26(→1): Valid L2 output — clean pass
    it("validates valid L2 output with clean pass", () => {
        const post = makePost();
        const result = validateL2Output(validL2Json(), post);

        expect(result.valid).toBe(true);
        if (result.valid) {
            expect(result.data.category).toBe("zprava");
            expect(result.data.sentiment).toBe(0.3);
            expect(result.data.confidence).toBe(0.8);
            expect(result.issues).toHaveLength(0);
        }
    });

    // Test #27(→2): Valid L3 output — clean pass
    it("validates valid L3 output with clean pass", () => {
        const post = makePost();
        const result = validateL3Output(validL3Json(), post);

        expect(result.valid).toBe(true);
        if (result.valid) {
            expect(result.data.relevance).toBe(0.7);
            expect(result.issues).toHaveLength(0);
        }
    });

    // Test #28(→3): JSON parse failure
    it("returns retryable failure on JSON parse error", () => {
        const post = makePost();
        const result = validateL2Output("not json {{{", post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
            expect(result.error).toContain("JSON parse failed");
        }
    });

    // Test #29(→4): Zod — invalid category
    it("fails on invalid category enum value", () => {
        const post = makePost();
        const result = validateL2Output(validL2Json({ category: "invalid_category" }), post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
            expect(result.error).toContain("Zod validation failed");
        }
    });

    // Test #30(→5): Zod — sentiment out of range (> 1.0)
    it("fails on sentiment > 1.0", () => {
        const post = makePost();
        const result = validateL2Output(validL2Json({ sentiment: 1.5 }), post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
        }
    });

    // Test #31(→6): Zod — confidence out of range (< 0.0)
    it("fails on confidence < 0.0", () => {
        const post = makePost();
        const result = validateL2Output(validL2Json({ confidence: -0.1 }), post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
        }
    });

    // Test #32(→7): Zod — relevance out of range
    it("fails on relevance > 1.0", () => {
        const post = makePost();
        const result = validateL3Output(validL3Json({ relevance: 2.0 }), post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
        }
    });

    // Test #33(→8): Zod — summary too short
    it("fails on summary shorter than 10 characters", () => {
        const post = makePost();
        const result = validateL3Output(validL3Json({ summary: "ab" }), post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
            expect(result.error).toContain("Zod validation failed");
        }
    });

    // Test #34(→9): B2 — URL in summary
    it("flags URL in L3 summary as warning issue", () => {
        const post = makePost();
        const result = validateL3Output(
            validL3Json({ summary: "Check this link https://example.com for more info on AI" }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            const urlIssue = result.issues.find(i => i.type === "url_in_summary");
            expect(urlIssue).toBeDefined();
            expect(urlIssue?.severity).toBe("warning");
        }
    });

    // Test #35(→10): B2 — Prompt leak detected (L2)
    it("rejects output containing L2 system prompt fragment", () => {
        const post = makePost();
        // Inject prompt leak phrase into the raw JSON (model might echo system prompt)
        const leakedOutput = JSON.stringify({
            category: "zprava",
            sentiment: 0.3,
            confidence: 0.8,
            _debug: "you are a content categorization assistant",
        });
        const result = validateL2Output(leakedOutput, post);

        // Zod should still pass (additionalProperties is not enforced by Zod in strip mode)
        // But prompt leak detection should catch it
        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
            expect(result.error).toContain("Prompt leak detected");
        }
    });

    // Test #36(→11): B2 — Category/sentiment mismatch
    it("flags rage-bait with positive sentiment as mismatch", () => {
        const post = makePost();
        const result = validateL2Output(
            validL2Json({ category: "rage-bait", sentiment: 0.9 }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            const mismatch = result.issues.find(i => i.type === "category_sentiment_mismatch");
            expect(mismatch).toBeDefined();
            expect(mismatch?.severity).toBe("warning");
        }
    });

    // Test #37(→12): B2 — Summary too long
    it("flags summary exceeding 80% of post text length", () => {
        const shortPost = makePost({ content: { text: "Short post." } });
        const result = validateL3Output(
            validL3Json({
                summary: "This summary is much longer than the original short post and exceeds the threshold.",
            }),
            shortPost,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            const longSummary = result.issues.find(i => i.type === "summary_too_long");
            expect(longSummary).toBeDefined();
        }
    });

    // Test #38(→13): B2 — Perfect scores
    it("flags perfect relevance score as suspicious", () => {
        const post = makePost();
        const result = validateL3Output(
            validL3Json({ relevance: 1.0 }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            const perfect = result.issues.find(i => i.type === "perfect_scores");
            expect(perfect).toBeDefined();
        }
    });

    // Test #39(→14): B2 — Empty summary (whitespace only)
    it("rejects whitespace-only summary", () => {
        const post = makePost();
        // Zod min(10) should catch this, but if it doesn't (e.g. 10 spaces), our check catches it
        const result = validateL3Output(
            validL3Json({ summary: "          " }), // 10 spaces — passes Zod min(10) by length
            post,
        );

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
        }
    });

    // Test #40(→15): B2 — Empty reason (whitespace only)
    it("rejects whitespace-only reason", () => {
        const post = makePost();
        const result = validateL3Output(
            validL3Json({ reason: "          " }), // 10 spaces
            post,
        );

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
        }
    });

    // Test #41(→16): B3 — Low confidence + specific category
    it("flags low confidence with specific category", () => {
        const post = makePost();
        const result = validateL2Output(
            validL2Json({ confidence: 0.1, category: "analyza" }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            // Should have a B3 issue about low confidence
            const crossIssue = result.issues.find(
                i => i.detail.includes("Low confidence"),
            );
            expect(crossIssue).toBeDefined();
        }
    });

    // Test #42(→17): B3 — Perfect confidence + neutral sentiment
    it("flags perfect confidence with exactly neutral sentiment", () => {
        const post = makePost();
        const result = validateL2Output(
            validL2Json({ confidence: 1.0, sentiment: 0.0 }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            const perfect = result.issues.find(i => i.type === "perfect_scores");
            expect(perfect).toBeDefined();
        }
    });

    // Test #43(→18): Multiple issues cumulative
    it("accumulates multiple issues in single result", () => {
        const post = makePost();
        // rage-bait + positive sentiment + low confidence = multiple issues
        const result = validateL2Output(
            validL2Json({ category: "rage-bait", sentiment: 0.9, confidence: 0.1 }),
            post,
        );

        expect(result.valid).toBe(true);
        if (result.valid) {
            // Should have at least 2 issues:
            // 1. category_sentiment_mismatch (rage-bait + 0.9)
            // 2. Low confidence + specific category (B3)
            expect(result.issues.length).toBeGreaterThanOrEqual(2);
        }
    });

    // Test #44(→19): parseAndValidate — valid JSON + valid schema
    it("parseAndValidate returns success for valid input", () => {
        const result = parseAndValidate(validL2Json(), L2OutputSchema);

        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.category).toBe("zprava");
        }
    });

    // Test #45(→20): parseAndValidate — valid JSON + invalid schema
    it("parseAndValidate returns failure for schema mismatch", () => {
        const result = parseAndValidate(
            JSON.stringify({ wrong_field: true }),
            L2OutputSchema,
        );

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.error).toContain("Zod validation failed");
        }
    });

    // Test #46(→21): B2 — L3 prompt leak detected
    it("rejects L3 output containing L3 system prompt fragment", () => {
        const post = makePost();
        const leakedOutput = JSON.stringify({
            relevance: 0.5,
            summary: "The post discusses you are a relevance scoring assistant in detail.",
            reason: "Contains evaluation methodology information.",
        });
        const result = validateL3Output(leakedOutput, post);

        expect(result.valid).toBe(false);
        if (!result.valid) {
            expect(result.retryable).toBe(true);
            expect(result.error).toContain("Prompt leak detected");
        }
    });
});
