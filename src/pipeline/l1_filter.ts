// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 6 — L1 Filter Engine
 *
 * First stage of the filter pipeline. Processes NormalizedPost[] through
 * 4 stages in horizontal batching order:
 *   Stage 1: Blocklist (muted accounts + keywords) — O(1)/<0.01ms
 *   Stage 2: Language detection (franc-min) — <1ms CPU
 *   Stage 3: Embedding generation (OllamaClient.embed()) — ~50ms network
 *   Stage 4: Cosine similarity dedup — <20ms CPU
 *
 * Cheapest filters first — embedding is computed ONLY for posts that
 * survive blocklist + language checks.
 *
 * Data entering L1 is ALREADY §9.2 web-safety sanitized. L1 FILTERS,
 * it does not sanitize.
 *
 * @module pipeline/l1_filter
 */

import { franc } from "franc-min";
import type { OllamaClient } from "../llm/ollama_client.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import { resolveSourcePriority, type ResolvedPriority } from "./source_priority.js";

// ============================================================================
// ISO 639-3 → ISO 639-1 MAPPING
// ============================================================================

/**
 * ISO 639-3 → ISO 639-1 mapping for franc-min output → config comparison.
 * franc-min returns 3-char codes ("ces"), config uses 2-char ("cs").
 * 38 pairs cover >95% of realistic social media content.
 * Unknown code → fail-open (post passes).
 */
export const ISO_639_3_TO_1: Readonly<Record<string, string>> = {
    ces: "cs",   // Czech
    slk: "sk",   // Slovak
    eng: "en",   // English
    deu: "de",   // German
    fra: "fr",   // French
    spa: "es",   // Spanish
    ita: "it",   // Italian
    pol: "pl",   // Polish
    por: "pt",   // Portuguese
    nld: "nl",   // Dutch
    rus: "ru",   // Russian
    ukr: "uk",   // Ukrainian
    zho: "zh",   // Chinese
    jpn: "ja",   // Japanese
    kor: "ko",   // Korean
    ara: "ar",   // Arabic
    hin: "hi",   // Hindi
    tur: "tr",   // Turkish
    vie: "vi",   // Vietnamese
    tha: "th",   // Thai
    ron: "ro",   // Romanian
    hun: "hu",   // Hungarian
    bul: "bg",   // Bulgarian
    hrv: "hr",   // Croatian
    srp: "sr",   // Serbian
    dan: "da",   // Danish
    fin: "fi",   // Finnish
    nor: "no",   // Norwegian
    swe: "sv",   // Swedish
    ell: "el",   // Greek
    heb: "he",   // Hebrew
    ind: "id",   // Indonesian
    msa: "ms",   // Malay
    cat: "ca",   // Catalan
    kat: "ka",   // Georgian
    lit: "lt",   // Lithuanian
    lav: "lv",   // Latvian
    est: "et",   // Estonian
};

// ============================================================================
// TYPES
// ============================================================================

/** Config subset for L1 Filter — extracted from Layer1ConfigSchema + operator models config */
export interface L1Config {
    /** Muted account handles (case-insensitive match) */
    mutedAccounts: string[];
    /** Muted keywords (case-insensitive substring match in content.text) */
    mutedKeywords: string[];
    /** Cosine similarity threshold for dedup (default 0.95) */
    dedupThreshold: number;
    /** Dedup comparison window in days (default 7) */
    dedupWindowDays: number;
    /** Enable language detection via franc-min (default true) */
    languageDetection: boolean;
    /** ISO 639-1 codes for allowed languages (default ["cs", "en", "sk"]) */
    allowedLanguages: string[];
    /** Ollama embedding model name (from operator.yaml models.embedding) */
    embeddingModel: string;
}

/** Dependencies injected into L1 Filter */
export interface L1Dependencies {
    /** Database Manager — for insertEmbedding(), getRecentEmbeddings() */
    db: DatabaseManager;
    /** OllamaClient — for embed() calls */
    ollama: OllamaClient;
    /** Audit Logger — for logging filter decisions and errors */
    auditLogger: AuditLogger;
    /** Optional cycle-level abort signal forwarded into ollama.embed calls. */
    signal?: AbortSignal;
}

/** Why a post was filtered at L1 */
export type L1FilterReason =
    | "blocklist_account"
    | "blocklist_keyword"
    | "language"
    | "dedup"
    | "never_filter_bypass";

/** Per-post result from L1 filtering */
export interface L1PostResult {
    /** The original post */
    post: NormalizedPost;
    /** Whether the post passed L1 */
    passed: boolean;
    /** Filter reason if blocked, null if passed */
    reason: L1FilterReason | null;
    /** Embedding vector if computed (for DB storage), undefined if not computed */
    embedding?: Float32Array;
    /** ID of similar post if dedup triggered */
    similarPostId?: string;
    /** Cosine similarity score if dedup was checked */
    similarity?: number;
    /** Detected language ISO 639-1 code, null if detection disabled/failed */
    detectedLang?: string | null;
    /** Shell 6: Resolved source priority for this post's author */
    sourcePriority?: ResolvedPriority;
}

/** Aggregate result from filterL1() */
export interface L1FilterResult {
    /** Posts that passed all L1 stages */
    passed: L1PostResult[];
    /** Posts that were filtered out */
    filtered: L1PostResult[];
    /** Per-reason filter counts */
    stats: {
        total: number;
        passed: number;
        blocklist_account: number;
        blocklist_keyword: number;
        language: number;
        dedup: number;
        errors: number;
        never_filter_bypass: number;
    };
}

// ============================================================================
// STAGE 1 — BLOCKLIST CHECK
// ============================================================================

/**
 * Check post against muted accounts and keywords.
 *
 * - Muted accounts: EXACT match on author.handle (case-insensitive).
 *   O(1) lookup via Set.
 * - Muted keywords: SUBSTRING match on content.text (case-insensitive).
 *   O(n) where n = number of keywords.
 *
 * @param post - NormalizedPost to check
 * @param mutedAccounts - Set of lowercased muted account handles
 * @param mutedKeywords - Array of lowercased muted keywords
 * @returns Stage result with blocked status and reason
 */
export function checkBlocklist(
    post: NormalizedPost,
    mutedAccounts: Set<string>,
    mutedKeywords: string[],
): { blocked: boolean; reason: L1FilterReason | null } {
    // 1. Account check — O(1) Set lookup
    if (mutedAccounts.has(post.author.handle.toLowerCase())) {
        return { blocked: true, reason: "blocklist_account" };
    }

    // 2. Keyword check — O(n) substring search
    const lowerText = post.content.text.toLowerCase();
    for (const keyword of mutedKeywords) {
        if (lowerText.includes(keyword)) {
            return { blocked: true, reason: "blocklist_keyword" };
        }
    }

    return { blocked: false, reason: null };
}

// ============================================================================
// STAGE 2 — LANGUAGE DETECTION
// ============================================================================

/**
 * Detect language and check against allowed list.
 *
 * Logic:
 * 1. If config.languageDetection === false → pass all (no detection)
 * 2. If post.content.lang exists → use it (scraper detected language, ISO 639-1)
 * 3. If post.content.lang is missing → use franc-min to detect
 * 4. If franc-min returns "und" (undetermined) → PASS (fail-open, conservative)
 * 5. Convert ISO 639-3 → ISO 639-1, check against allowedLanguages
 * 6. If mapping not found → pass (fail-open, unknown language)
 * 7. If not in allowed list → block with reason "language"
 */
export function checkLanguage(
    post: NormalizedPost,
    config: L1Config,
): { blocked: boolean; reason: L1FilterReason | null; detectedLang: string | null } {
    // Detection disabled → pass all
    if (!config.languageDetection) {
        return { blocked: false, reason: null, detectedLang: null };
    }

    // If scraper already detected language → use it directly (ISO 639-1)
    let langCode: string | null = null;
    if (post.content.lang) {
        langCode = post.content.lang;
    } else {
        // Use franc-min to detect — returns ISO 639-3
        const detected639_3 = franc(post.content.text);
        if (detected639_3 === "und") {
            // Undetermined (short text) → PASS (fail-open)
            return { blocked: false, reason: null, detectedLang: null };
        }
        // Convert ISO 639-3 → ISO 639-1
        langCode = ISO_639_3_TO_1[detected639_3] ?? null;
        if (langCode === null) {
            // Unknown language code → PASS (fail-open)
            return { blocked: false, reason: null, detectedLang: detected639_3 };
        }
    }

    // Check against allowed languages
    if (!config.allowedLanguages.includes(langCode)) {
        return { blocked: true, reason: "language", detectedLang: langCode };
    }

    return { blocked: false, reason: null, detectedLang: langCode };
}

// ============================================================================
// STAGE 3 — EMBEDDING GENERATION
// ============================================================================

/**
 * Generate embedding for post text via OllamaClient.embed().
 *
 * If embed call fails (timeout, connection error) → returns null.
 * FAIL-OPEN: embedding failure does NOT block the post.
 * Error is logged to audit logger.
 */
export async function generateEmbedding(
    post: NormalizedPost,
    model: string,
    ollama: OllamaClient,
    auditLogger: AuditLogger,
    signal?: AbortSignal,
): Promise<Float32Array | null> {
    try {
        const vector = await ollama.embed(
            {
                model,
                input: post.content.text,
            },
            { signal },
        );
        return vector; // Already Float32Array from OllamaClient
    } catch (error) {
        // FAIL-OPEN: embedding failure → post passes L1, log error
        auditLogger.log(
            "system",
            "l1_embedding_error",
            post.id,
            {
                error: error instanceof Error ? error.message : String(error),
                model,
            },
        );
        return null;
    }
}

// ============================================================================
// STAGE 4 — COSINE SIMILARITY DEDUP
// ============================================================================

/**
 * Compute cosine similarity between two Float32Array vectors.
 *
 * Formula: cos(A, B) = (A · B) / (|A| × |B|)
 *
 * Edge cases:
 * - Mismatched lengths → return 0.0
 * - Empty vectors (length 0) → return 0.0
 * - Zero magnitude → return 0.0 (NOT NaN/Infinity)
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
    // Defensive: mismatched lengths or empty
    if (a.length !== b.length || a.length === 0) {
        return 0.0;
    }

    let dotProduct = 0.0;
    let magnitudeA = 0.0;
    let magnitudeB = 0.0;

    for (let i = 0; i < a.length; i++) {
        dotProduct += a[i] * b[i];
        magnitudeA += a[i] * a[i];
        magnitudeB += b[i] * b[i];
    }

    magnitudeA = Math.sqrt(magnitudeA);
    magnitudeB = Math.sqrt(magnitudeB);

    // Zero vector → return 0.0, NOT NaN/Infinity
    if (magnitudeA === 0.0 || magnitudeB === 0.0) {
        return 0.0;
    }

    return dotProduct / (magnitudeA * magnitudeB);
}

/**
 * Check a new embedding against recent embeddings from DB.
 * Linear scan — tracks max similarity and corresponding postId.
 */
export function checkDedup(
    newEmbedding: Float32Array,
    recentEmbeddings: Array<{ postId: string; vector: Float32Array }>,
    threshold: number,
): { blocked: boolean; reason: L1FilterReason | null; similarPostId: string | null; similarity: number | null } {
    let maxSimilarity = 0.0;
    let mostSimilarId: string | null = null;

    for (const { postId, vector } of recentEmbeddings) {
        const sim = cosineSimilarity(newEmbedding, vector);
        if (sim > maxSimilarity) {
            maxSimilarity = sim;
            mostSimilarId = postId;
        }
    }

    if (maxSimilarity >= threshold) {
        return {
            blocked: true,
            reason: "dedup",
            similarPostId: mostSimilarId,
            similarity: maxSimilarity,
        };
    }

    return {
        blocked: false,
        reason: null,
        similarPostId: maxSimilarity > 0 ? mostSimilarId : null,
        similarity: maxSimilarity > 0 ? maxSimilarity : null,
    };
}

// ============================================================================
// MAIN ENTRY POINT
// ============================================================================

/**
 * Process array of NormalizedPost through 4-stage L1 filter.
 *
 * HORIZONTAL LAYER BATCHING:
 * 1. ALL posts → Stage 1 (blocklist) → survivors
 * 2. ALL survivors → Stage 2 (language) → survivors
 * 3. ALL survivors → Stage 3 (embedding generation) — model loaded once
 * 4. ALL survivors → Stage 4 (cosine similarity dedup) — against recent + new
 *
 * Within-batch dedup: new embeddings join the comparison pool immediately
 * so bot-net batches (3× same post) get caught.
 *
 * Passed posts' embeddings are stored in DB via db.insertEmbedding().
 */
export async function filterL1(
    posts: NormalizedPost[],
    config: L1Config,
    deps: L1Dependencies,
): Promise<L1FilterResult> {
    const passed: L1PostResult[] = [];
    const filtered: L1PostResult[] = [];
    const stats = {
        total: posts.length,
        passed: 0,
        blocklist_account: 0,
        blocklist_keyword: 0,
        language: 0,
        dedup: 0,
        errors: 0,
        never_filter_bypass: 0,
    };

    // Pre-compute: lowercase muted accounts → Set for O(1) lookup
    const mutedAccountsSet = new Set(
        config.mutedAccounts.map((a) => a.toLowerCase()),
    );
    // Pre-compute: lowercase muted keywords
    const lowerKeywords = config.mutedKeywords.map((k) => k.toLowerCase());

    // ═════════════════════════════════════
    // Shell 6 Pre-Stage: Source Priority Resolution
    // Posts with never_filter bypass ALL L1 stages
    // ═════════════════════════════════════
    const sourcePriorities = new Map<string, ResolvedPriority>();
    const afterPriorityFilter: NormalizedPost[] = [];

    for (const post of posts) {
        const priority = resolveSourcePriority(post.platform, post.author.handle, deps.db);
        sourcePriorities.set(post.id, priority);

        if (priority.priority === 'never_filter') {
            // Bypass ALL L1 stages — always pass
            stats.never_filter_bypass++;
            stats.passed++;
            passed.push({
                post,
                passed: true,
                reason: null,
                sourcePriority: priority,
            });
        } else {
            afterPriorityFilter.push(post);
        }
    }

    // ═════════════════════════════════════
    // Stage 1: Blocklist (ALL posts except never_filter)
    // ═════════════════════════════════════
    const afterBlocklist: NormalizedPost[] = [];
    for (const post of afterPriorityFilter) {
        const result = checkBlocklist(post, mutedAccountsSet, lowerKeywords);
        if (result.blocked) {
            stats[result.reason as "blocklist_account" | "blocklist_keyword"]++;
            filtered.push({
                post,
                passed: false,
                reason: result.reason,
            });
        } else {
            afterBlocklist.push(post);
        }
    }

    // ═════════════════════════════════════
    // Stage 2: Language (survivors from Stage 1)
    // ═════════════════════════════════════
    const afterLanguage: NormalizedPost[] = [];
    const langResults = new Map<string, string | null>(); // postId → detectedLang
    for (const post of afterBlocklist) {
        const result = checkLanguage(post, config);
        langResults.set(post.id, result.detectedLang);
        if (result.blocked) {
            stats.language++;
            filtered.push({
                post,
                passed: false,
                reason: "language",
                detectedLang: result.detectedLang,
            });
        } else {
            afterLanguage.push(post);
        }
    }

    // Early exit: if no posts survived stages 1-2, skip embedding + dedup
    if (afterLanguage.length === 0) {
        return { passed, filtered, stats };
    }

    // ═════════════════════════════════════
    // Stage 3: Embedding generation (survivors from Stage 2)
    // ═════════════════════════════════════
    const embeddings = new Map<string, Float32Array>();
    for (const post of afterLanguage) {
        const vector = await generateEmbedding(
            post,
            config.embeddingModel,
            deps.ollama,
            deps.auditLogger,
            deps.signal,
        );
        if (vector !== null) {
            embeddings.set(post.id, vector);
        } else {
            stats.errors++;
        }
    }

    // ═════════════════════════════════════
    // Stage 4: Dedup (survivors with/without embeddings)
    // ═════════════════════════════════════
    // Load recent embeddings from DB ONCE
    const recentEmbeddings = deps.db.getRecentEmbeddings(config.dedupWindowDays);

    // Pool of "known" embeddings: start with DB, add new ones as they pass
    const allRecentEmbeddings = [...recentEmbeddings];

    for (const post of afterLanguage) {
        const embedding = embeddings.get(post.id);

        if (!embedding) {
            // Embedding generation failed → PASS (fail-open)
            passed.push({
                post,
                passed: true,
                reason: null,
                detectedLang: langResults.get(post.id),
            });
            stats.passed++;
            continue;
        }

        const dedupResult = checkDedup(
            embedding,
            allRecentEmbeddings,
            config.dedupThreshold,
        );

        if (dedupResult.blocked) {
            stats.dedup++;
            filtered.push({
                post,
                passed: false,
                reason: "dedup",
                embedding,
                similarPostId: dedupResult.similarPostId ?? undefined,
                similarity: dedupResult.similarity ?? undefined,
                detectedLang: langResults.get(post.id),
            });
        } else {
            passed.push({
                post,
                passed: true,
                reason: null,
                embedding,
                similarity: dedupResult.similarity ?? undefined,
                detectedLang: langResults.get(post.id),
            });
            stats.passed++;

            // Add to pool so WITHIN-BATCH dedup works
            allRecentEmbeddings.push({ postId: post.id, vector: embedding });
        }
    }

    // Attach source priority to all passed/filtered results from stages 1-4
    for (const result of [...passed, ...filtered]) {
        if (!result.sourcePriority) {
            result.sourcePriority = sourcePriorities.get(result.post.id);
        }
    }

    // Store passed embeddings in DB for future dedup
    for (const result of passed) {
        if (result.embedding) {
            deps.db.insertEmbedding(
                result.post.id,
                result.embedding,
                config.embeddingModel,
            );
        }
    }

    return { passed, filtered, stats };
}
