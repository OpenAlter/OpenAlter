// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for Shell 2 Module 6 — L1 Filter Engine
 *
 * 30 tests covering:
 * - Stage 1: Blocklist (tests #1-6)
 * - Stage 2: Language detection (tests #7-12)
 * - Stage 3+4: Cosine similarity + dedup (tests #13-22)
 * - Integration: Full pipeline, stats, edge cases (tests #23-30)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
    filterL1,
    checkBlocklist,
    checkLanguage,
    generateEmbedding,
    checkDedup,
    cosineSimilarity,
    ISO_639_3_TO_1,
    type L1Config,
    type L1Dependencies,
} from "../../src/pipeline/l1_filter.js";
import type { OllamaClient } from "../../src/llm/ollama_client.js";
import type { DatabaseManager } from "../../src/storage/database.js";
import type { AuditLogger } from "../../src/storage/audit_logger.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";

// ============================================================================
// FIXTURES & HELPERS
// ============================================================================

function makePost(overrides: Partial<{
    id: string;
    platform: "twitter" | "youtube" | "rss";
    author: { handle: string; displayName?: string };
    content: { text: string; lang?: string };
    media: Array<{ type: "image" | "video" | "gif" | "link"; url: string }>;
    metrics: { likes?: number; reposts?: number; replies?: number };
    timestamps: { created: string; scraped: string };
    raw_url: string;
}> = {}): NormalizedPost {
    const now = new Date().toISOString();
    return {
        id: overrides.id ?? `post-${Math.random().toString(36).slice(2, 8)}`,
        platform: overrides.platform ?? "twitter",
        author: { handle: "@testuser", displayName: "", ...overrides.author },
        content: { text: "Test post content for testing purposes", ...overrides.content },
        metrics: { likes: 0, reposts: 0, replies: 0, ...overrides.metrics },
        timestamps: { created: now, scraped: now, ...overrides.timestamps },
        raw_url: overrides.raw_url ?? "https://x.com/test/1",
    };
}

function makeConfig(overrides: Partial<L1Config> = {}): L1Config {
    return {
        mutedAccounts: [],
        mutedKeywords: [],
        dedupThreshold: 0.95,
        dedupWindowDays: 7,
        languageDetection: true,
        allowedLanguages: ["cs", "en", "sk"],
        embeddingModel: "nomic-embed-text",
        ...overrides,
    };
}

let mockOllama: { embed: ReturnType<typeof vi.fn> };
let mockDb: {
    getRecentEmbeddings: ReturnType<typeof vi.fn>;
    insertEmbedding: ReturnType<typeof vi.fn>;
    getRawDatabase: ReturnType<typeof vi.fn>;
};
let mockAuditLogger: { log: ReturnType<typeof vi.fn> };
let deps: L1Dependencies;

beforeEach(() => {
    mockOllama = {
        embed: vi.fn().mockResolvedValue(new Float32Array([1, 0, 0])),
    };
    mockDb = {
        getRecentEmbeddings: vi.fn().mockReturnValue([]),
        insertEmbedding: vi.fn(),
        getRawDatabase: vi.fn().mockReturnValue({
            prepare: vi.fn().mockReturnValue({
                get: vi.fn().mockReturnValue(undefined),
                all: vi.fn().mockReturnValue([]),
            }),
        }),
    };
    mockAuditLogger = {
        log: vi.fn(),
    };
    deps = {
        ollama: mockOllama as unknown as OllamaClient,
        db: mockDb as unknown as DatabaseManager,
        auditLogger: mockAuditLogger as unknown as AuditLogger,
    };
});

// ============================================================================
// STAGE 1 — BLOCKLIST
// ============================================================================

describe("L1Filter", () => {
    // ── Test #1 ──────────────────────────────────────────────────
    it("#1 blocklist: muted account match (case-insensitive)", () => {
        const post = makePost({ author: { handle: "@SpamBot" } });
        const result = checkBlocklist(
            post,
            new Set(["@spambot"]),
            [],
        );
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("blocklist_account");
    });

    // ── Test #2 ──────────────────────────────────────────────────
    it("#2 blocklist: muted account no match", () => {
        const post = makePost({ author: { handle: "@legitimate" } });
        const result = checkBlocklist(
            post,
            new Set(["@spambot"]),
            [],
        );
        expect(result.blocked).toBe(false);
        expect(result.reason).toBeNull();
    });

    // ── Test #3 ──────────────────────────────────────────────────
    it("#3 blocklist: muted keyword match", () => {
        const post = makePost({ content: { text: "Best casino online" } });
        const result = checkBlocklist(
            post,
            new Set<string>(),
            ["casino"],
        );
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("blocklist_keyword");
    });

    // ── Test #4 ──────────────────────────────────────────────────
    it("#4 blocklist: keyword substring match", () => {
        const post = makePost({ content: { text: "bitcoin price today" } });
        const result = checkBlocklist(
            post,
            new Set<string>(),
            ["bit"],
        );
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("blocklist_keyword");
    });

    // ── Test #5 ──────────────────────────────────────────────────
    it("#5 blocklist: keyword case-insensitive", () => {
        const post = makePost({ content: { text: "This is SPAM content" } });
        const result = checkBlocklist(
            post,
            new Set<string>(),
            ["spam"],
        );
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("blocklist_keyword");
    });

    // ── Test #6 ──────────────────────────────────────────────────
    it("#6 blocklist: empty lists → all pass", () => {
        const post = makePost();
        const result = checkBlocklist(
            post,
            new Set<string>(),
            [],
        );
        expect(result.blocked).toBe(false);
        expect(result.reason).toBeNull();
    });

    // ============================================================================
    // STAGE 2 — LANGUAGE DETECTION
    // ============================================================================

    // ── Test #7 ──────────────────────────────────────────────────
    it("#7 language: allowed language passes", () => {
        const post = makePost({ content: { text: "Hello world", lang: "cs" } });
        const config = makeConfig({ allowedLanguages: ["cs", "en"] });
        const result = checkLanguage(post, config);
        expect(result.blocked).toBe(false);
        expect(result.detectedLang).toBe("cs");
    });

    // ── Test #8 ──────────────────────────────────────────────────
    it("#8 language: disallowed language filtered", () => {
        const post = makePost({ content: { text: "สวัสดี", lang: "th" } });
        const config = makeConfig({ allowedLanguages: ["cs", "en"] });
        const result = checkLanguage(post, config);
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("language");
        expect(result.detectedLang).toBe("th");
    });

    // ── Test #9 ──────────────────────────────────────────────────
    it("#9 language: detection disabled → pass all", () => {
        const post = makePost({ content: { text: "何かのテキスト" } });
        const config = makeConfig({ languageDetection: false });
        const result = checkLanguage(post, config);
        expect(result.blocked).toBe(false);
        expect(result.detectedLang).toBeNull();
    });

    // ── Test #10 ─────────────────────────────────────────────────
    it("#10 language: franc-min ISO 639-3 → 639-1 mapping (Czech text)", () => {
        // franc-min detects from text when content.lang is absent
        // Using a long enough Czech text for franc to identify
        const post = makePost({
            content: {
                text: "Dnes je krásný den a slunce svítí nad celou Prahou, lidé se procházejí po Karlově mostě a užívají si krásného počasí",
            },
        });
        const config = makeConfig({ allowedLanguages: ["cs", "en", "sk"] });
        const result = checkLanguage(post, config);
        // Should detect Czech (ces → cs) and pass
        expect(result.blocked).toBe(false);
        // franc should detect it as some language (likely Czech)
        expect(result.detectedLang).not.toBeNull();
    });

    // ── Test #11 ─────────────────────────────────────────────────
    it("#11 language: franc 'und' → pass (fail-open for short text)", () => {
        const post = makePost({ content: { text: "OK" } });
        const config = makeConfig({ allowedLanguages: ["cs", "en"] });
        const result = checkLanguage(post, config);
        // "OK" is too short for franc to determine → "und" → pass
        expect(result.blocked).toBe(false);
    });

    // ── Test #12 ─────────────────────────────────────────────────
    it("#12 language: scraper lang takes priority over franc", () => {
        const post = makePost({
            content: { text: "This is English text but scraper says cs", lang: "en" },
        });
        const config = makeConfig({ allowedLanguages: ["en", "cs"] });
        const result = checkLanguage(post, config);
        // Should use "en" from scraper, not call franc
        expect(result.blocked).toBe(false);
        expect(result.detectedLang).toBe("en");
    });

    // ============================================================================
    // STAGE 4 — COSINE SIMILARITY
    // ============================================================================

    // ── Test #13 ─────────────────────────────────────────────────
    it("#13 cosine similarity: identical vectors → 1.0", () => {
        const a = new Float32Array([1, 2, 3]);
        const b = new Float32Array([1, 2, 3]);
        expect(cosineSimilarity(a, b)).toBeCloseTo(1.0, 6);
    });

    // ── Test #14 ─────────────────────────────────────────────────
    it("#14 cosine similarity: orthogonal vectors → 0.0", () => {
        const a = new Float32Array([1, 0, 0]);
        const b = new Float32Array([0, 1, 0]);
        expect(cosineSimilarity(a, b)).toBeCloseTo(0.0, 6);
    });

    // ── Test #15 ─────────────────────────────────────────────────
    it("#15 cosine similarity: known angle (cos 45°)", () => {
        const a = new Float32Array([1, 0]);
        const b = new Float32Array([1, 1]);
        // cos(45°) = 1/√2 ≈ 0.7071
        expect(cosineSimilarity(a, b)).toBeCloseTo(Math.SQRT1_2, 4);
    });

    // ── Test #16 ─────────────────────────────────────────────────
    it("#16 cosine similarity: empty vectors → 0.0", () => {
        const a = new Float32Array(0);
        const b = new Float32Array(0);
        expect(cosineSimilarity(a, b)).toBe(0.0);
    });

    // ── Test #17 ─────────────────────────────────────────────────
    it("#17 cosine similarity: zero vector → 0.0 (not NaN)", () => {
        const a = new Float32Array([0, 0, 0]);
        const b = new Float32Array([1, 2, 3]);
        const result = cosineSimilarity(a, b);
        expect(result).toBe(0.0);
        expect(Number.isNaN(result)).toBe(false);
    });

    // ============================================================================
    // DEDUP CHECK
    // ============================================================================

    // ── Test #18 ─────────────────────────────────────────────────
    it("#18 dedup: similarity > threshold → filtered", () => {
        const newEmb = new Float32Array([1, 0, 0]);
        const recent = [
            { postId: "old-1", vector: new Float32Array([1, 0, 0]) }, // identical
        ];
        const result = checkDedup(newEmb, recent, 0.95);
        expect(result.blocked).toBe(true);
        expect(result.reason).toBe("dedup");
        expect(result.similarPostId).toBe("old-1");
        expect(result.similarity).toBeCloseTo(1.0, 4);
    });

    // ── Test #19 ─────────────────────────────────────────────────
    it("#19 dedup: similarity < threshold → passed", () => {
        const newEmb = new Float32Array([1, 0, 0]);
        const recent = [
            { postId: "old-1", vector: new Float32Array([0.5, 0.5, 0.707]) },
        ];
        const result = checkDedup(newEmb, recent, 0.95);
        expect(result.blocked).toBe(false);
        expect(result.reason).toBeNull();
    });

    // ── Test #20 ─────────────────────────────────────────────────
    it("#20 embedding failure → fail-open, post passes L1", async () => {
        const post = makePost({ content: { text: "Hello world", lang: "en" } });
        mockOllama.embed.mockRejectedValueOnce(new Error("timeout"));

        const config = makeConfig();
        const result = await filterL1([post], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.passed[0].post.id).toBe(post.id);
        expect(result.stats.errors).toBe(1);
        // Audit logger was called with the error
        expect(mockAuditLogger.log).toHaveBeenCalledWith(
            "system",
            "l1_embedding_error",
            post.id,
            expect.objectContaining({ error: "timeout" }),
        );
    });

    // ── Test #21 ─────────────────────────────────────────────────
    it("#21 dedup: empty DB (first cycle) → all pass", async () => {
        const post = makePost({ content: { text: "First ever post in the system", lang: "en" } });
        mockDb.getRecentEmbeddings.mockReturnValue([]);
        mockOllama.embed.mockResolvedValue(new Float32Array([1, 0, 0]));

        const config = makeConfig();
        const result = await filterL1([post], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.stats.dedup).toBe(0);
    });

    // ── Test #22 ─────────────────────────────────────────────────
    it("#22 within-batch dedup: 3 identical posts → only first passes", async () => {
        const post1 = makePost({ id: "p1", content: { text: "Identical content here for dedup testing", lang: "en" } });
        const post2 = makePost({ id: "p2", content: { text: "Identical content here for dedup testing", lang: "en" } });
        const post3 = makePost({ id: "p3", content: { text: "Identical content here for dedup testing", lang: "en" } });

        // All get the same embedding
        mockOllama.embed.mockResolvedValue(new Float32Array([1, 0, 0]));
        mockDb.getRecentEmbeddings.mockReturnValue([]);

        const config = makeConfig();
        const result = await filterL1([post1, post2, post3], config, deps);

        expect(result.passed).toHaveLength(1);
        expect(result.passed[0].post.id).toBe("p1");
        expect(result.filtered).toHaveLength(2);
        expect(result.filtered[0].reason).toBe("dedup");
        expect(result.filtered[1].reason).toBe("dedup");
        expect(result.stats.dedup).toBe(2);
    });

    // ============================================================================
    // INTEGRATION — FULL PIPELINE
    // ============================================================================

    // ── Test #23 ─────────────────────────────────────────────────
    it("#23 full pipeline: mixed posts → correct filtering", async () => {
        const blockedAccount = makePost({
            id: "blocked-acct",
            author: { handle: "@spambot" },
            content: { text: "Some content", lang: "en" },
        });
        const wrongLang = makePost({
            id: "wrong-lang",
            content: { text: "สวัสดีครับ ยินดีต้อนรับ", lang: "th" },
        });
        const duplicate = makePost({
            id: "dup",
            content: { text: "Unique content for testing", lang: "en" },
        });
        const original = makePost({
            id: "orig",
            content: { text: "Another unique content for testing", lang: "en" },
        });
        const passes = makePost({
            id: "passes",
            content: { text: "Good post that should pass through", lang: "en" },
        });

        // Original and dup have very similar embeddings
        mockOllama.embed
            .mockResolvedValueOnce(new Float32Array([1, 0, 0]))       // dup
            .mockResolvedValueOnce(new Float32Array([0, 1, 0]))       // orig
            .mockResolvedValueOnce(new Float32Array([0, 0, 1]));      // passes

        // DB has embedding very similar to dup
        mockDb.getRecentEmbeddings.mockReturnValue([
            { postId: "existing-1", vector: new Float32Array([1, 0, 0]) },
        ]);

        const config = makeConfig({
            mutedAccounts: ["@spambot"],
            allowedLanguages: ["en", "cs"],
        });

        const result = await filterL1(
            [blockedAccount, wrongLang, duplicate, original, passes],
            config,
            deps,
        );

        expect(result.stats.total).toBe(5);
        expect(result.stats.blocklist_account).toBe(1);
        expect(result.stats.language).toBe(1);
        expect(result.stats.dedup).toBe(1);
        expect(result.stats.passed).toBe(2);
        expect(result.passed).toHaveLength(2);
        expect(result.filtered).toHaveLength(3);
    });

    // ── Test #24 ─────────────────────────────────────────────────
    it("#24 stats: correct per-reason counts", async () => {
        const posts = [
            makePost({ id: "a1", author: { handle: "@muted" }, content: { text: "hello", lang: "en" } }),
            makePost({ id: "a2", content: { text: "casino bonus offer", lang: "en" } }),
            makePost({ id: "a3", content: { text: "Good post", lang: "en" } }),
        ];

        mockOllama.embed.mockResolvedValue(new Float32Array([1, 0, 0]));
        mockDb.getRecentEmbeddings.mockReturnValue([]);

        const config = makeConfig({
            mutedAccounts: ["@muted"],
            mutedKeywords: ["casino"],
        });

        const result = await filterL1(posts, config, deps);

        expect(result.stats.total).toBe(3);
        expect(result.stats.blocklist_account).toBe(1);
        expect(result.stats.blocklist_keyword).toBe(1);
        expect(result.stats.passed).toBe(1);
    });

    // ── Test #25 ─────────────────────────────────────────────────
    it("#25 empty input: empty array → empty result", async () => {
        const config = makeConfig();
        const result = await filterL1([], config, deps);

        expect(result.passed).toHaveLength(0);
        expect(result.filtered).toHaveLength(0);
        expect(result.stats.total).toBe(0);
        expect(result.stats.passed).toBe(0);
        // No calls to anything
        expect(mockOllama.embed).not.toHaveBeenCalled();
        expect(mockDb.getRecentEmbeddings).not.toHaveBeenCalled();
    });

    // ── Test #26 ─────────────────────────────────────────────────
    it("#26 blocklist blocks before embedding → embed() never called", async () => {
        const post = makePost({
            author: { handle: "@blocked" },
            content: { text: "Some text", lang: "en" },
        });

        const config = makeConfig({ mutedAccounts: ["@blocked"] });
        const result = await filterL1([post], config, deps);

        expect(result.filtered).toHaveLength(1);
        expect(result.filtered[0].reason).toBe("blocklist_account");
        // embed() was NOT called — blocklist stopped it
        expect(mockOllama.embed).not.toHaveBeenCalled();
    });

    // ── Test #27 ─────────────────────────────────────────────────
    it("#27 language blocks before embedding → embed() never called", async () => {
        const post = makePost({
            content: { text: "สวัสดีครับ", lang: "th" },
        });

        const config = makeConfig({ allowedLanguages: ["cs", "en"] });
        const result = await filterL1([post], config, deps);

        expect(result.filtered).toHaveLength(1);
        expect(result.filtered[0].reason).toBe("language");
        // embed() was NOT called — language stopped it
        expect(mockOllama.embed).not.toHaveBeenCalled();
    });

    // ── Test #28 ─────────────────────────────────────────────────
    it("#28 embedding stored for passed posts", async () => {
        const post = makePost({ content: { text: "Good content here", lang: "en" } });
        const embedding = new Float32Array([0.5, 0.3, 0.8]);
        mockOllama.embed.mockResolvedValue(embedding);
        mockDb.getRecentEmbeddings.mockReturnValue([]);

        const config = makeConfig();
        await filterL1([post], config, deps);

        expect(mockDb.insertEmbedding).toHaveBeenCalledWith(
            post.id,
            embedding,
            "nomic-embed-text",
        );
    });

    // ── Test #29 ─────────────────────────────────────────────────
    it("#29 embedding NOT stored for filtered (dedup) posts", async () => {
        const post = makePost({ id: "dup-post", content: { text: "Duplicate text", lang: "en" } });
        mockOllama.embed.mockResolvedValue(new Float32Array([1, 0, 0]));
        // DB has identical embedding
        mockDb.getRecentEmbeddings.mockReturnValue([
            { postId: "existing", vector: new Float32Array([1, 0, 0]) },
        ]);

        const config = makeConfig();
        const result = await filterL1([post], config, deps);

        expect(result.filtered).toHaveLength(1);
        expect(result.filtered[0].reason).toBe("dedup");
        // insertEmbedding NOT called — post was filtered
        expect(mockDb.insertEmbedding).not.toHaveBeenCalled();
    });

    // ── Test #30 ─────────────────────────────────────────────────
    it("#30 ISO 639-3 → 639-1 table: all 38 entries are valid 2-char codes", () => {
        const entries = Object.entries(ISO_639_3_TO_1);
        expect(entries.length).toBe(38);

        for (const [iso3, iso1] of entries) {
            // ISO 639-3 is exactly 3 chars
            expect(iso3).toHaveLength(3);
            // ISO 639-1 is exactly 2 chars
            expect(iso1).toHaveLength(2);
            // Both should be lowercase alpha
            expect(iso3).toMatch(/^[a-z]{3}$/);
            expect(iso1).toMatch(/^[a-z]{2}$/);
        }
    });
});
