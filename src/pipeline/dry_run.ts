// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Filter dry-run — runs a single pasted post through L1 blocklist/language,
 * L2 categorization, and L3 relevance scoring WITHOUT persisting anything.
 *
 * Powers the Dashboard "Try a post" panel (Shell 16 filter editor).
 *
 * Design: composes the same exported stage helpers the real pipeline uses
 *   - checkBlocklist / checkLanguage from l1_filter
 *   - buildL2Request / buildL3Request from llm/sanitizer
 *   - OllamaClient.chat
 *   - validateL2Output / validateL3Output from llm/output_validator
 *   - L2_PASS_CATEGORIES gate from l2_processor
 *   - relevance_threshold comparison
 *
 * Things the real pipeline does that dry-run SKIPS (by design):
 *   - DB writes (posts, filter_results, quarantine_log, feed_version)
 *   - L1 embedding + cosine-similarity dedup (needs DB-resident pool)
 *   - L3 RAG context (needs feedback history)
 *   - Audit log entries
 *   - VRAM unload between stages
 *   - callWithRetry on validation errors — dry-run fails fast and reports
 *
 * The sanitizer + validator + LLM call are identical to production, so the
 * verdict matches a real cycle for the same post (modulo RAG influence on L3
 * and dedup on L1, both noted in the response flags).
 */

import { randomBytes } from "node:crypto";
import type { FiltersConfig, OperatorConfig } from "../config/schemas.js";
import type { OllamaClient } from "../llm/ollama_client.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import { checkBlocklist, checkLanguage, type L1Config } from "./l1_filter.js";
import { L2_PASS_CATEGORIES } from "./l2_processor.js";
import { buildL2Request, buildL3Request, type InterestsConfig } from "../llm/sanitizer.js";
import { validateL2Output, validateL3Output } from "../llm/output_validator.js";
import type { L2Output, L3Output } from "../llm/output_validator.js";

export interface DryRunRequest {
    /** Raw post text as pasted by the operator. */
    text: string;
    /** Optional author handle. Defaults to "__dry_run__" so blocklist checks won't false-positive. */
    author?: string;
    /** Optional ISO 639-1 language hint (skips franc detection when present). */
    lang?: string;
}

export type DryRunL1Reason = "blocklist_account" | "blocklist_keyword" | "language";

export interface DryRunL1 {
    passed: boolean;
    reason?: DryRunL1Reason;
    language?: string;
    /** Always true — dry-run never queries the dedup pool. */
    dedupSkipped: true;
}

export interface DryRunL2 {
    /** Whether the L2 stage was reached and produced a valid verdict. */
    attempted: boolean;
    /** True when category ∈ L2_PASS_CATEGORIES (post would continue to L3). */
    passed: boolean;
    category?: L2Output["category"];
    sentiment?: number;
    confidence?: number;
    /** Set when the LLM output failed validation. */
    error?: string;
}

export interface DryRunL3 {
    attempted: boolean;
    /** True when LLM produced a valid score. */
    scored: boolean;
    relevance?: number;
    summary?: string;
    reason?: string;
    /** Always true — dry-run does not build RAG context (depends on feedback history). */
    ragSkipped: true;
    error?: string;
}

export type DryRunVerdict = "shown" | "quarantined" | "dropped_l1" | "dropped_l2" | "errored";

export interface DryRunResult {
    l1: DryRunL1;
    l2: DryRunL2;
    l3: DryRunL3;
    verdict: DryRunVerdict;
    elapsedMs: number;
}

export interface DryRunDeps {
    ollama: OllamaClient;
    /** Opaque accessor — returns L2/L3 values fragments to append to system prompts (Shell 8). */
    valuesFragments?: { l2: string; l3: string };
}

function buildSyntheticPost(text: string, author: string | undefined, lang: string | undefined): NormalizedPost {
    const id = `dry-run-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const nowIso = new Date().toISOString();
    return {
        id,
        platform: "twitter",
        author: {
            handle: author ?? "__dry_run__",
            displayName: "",
        },
        content: {
            text,
            ...(lang ? { lang } : {}),
        },
        timestamps: {
            created: nowIso,
            scraped: nowIso,
        },
        raw_url: `https://openalter.local/dry-run/${id}`,
    };
}

export async function runDryRun(
    req: DryRunRequest,
    operatorConfig: OperatorConfig,
    filtersConfig: FiltersConfig,
    deps: DryRunDeps,
): Promise<DryRunResult> {
    const started = Date.now();
    const post = buildSyntheticPost(req.text, req.author, req.lang);

    // ── L1 ── blocklist + language (embedding/dedup skipped)
    const mutedAccounts = new Set(filtersConfig.layer1.muted_accounts.map((a) => a.toLowerCase()));
    const mutedKeywords = filtersConfig.layer1.muted_keywords.map((k) => k.toLowerCase());
    const block = checkBlocklist(post, mutedAccounts, mutedKeywords);
    if (block.blocked) {
        return {
            l1: {
                passed: false,
                reason: block.reason as DryRunL1Reason,
                dedupSkipped: true,
            },
            l2: { attempted: false, passed: false },
            l3: { attempted: false, scored: false, ragSkipped: true },
            verdict: "dropped_l1",
            elapsedMs: Date.now() - started,
        };
    }

    const l1Config: L1Config = {
        mutedAccounts: filtersConfig.layer1.muted_accounts,
        mutedKeywords: filtersConfig.layer1.muted_keywords,
        dedupThreshold: filtersConfig.layer1.dedup_threshold,
        dedupWindowDays: filtersConfig.layer1.dedup_window_days,
        languageDetection: filtersConfig.layer1.language_detection,
        allowedLanguages: filtersConfig.layer1.allowed_languages,
        embeddingModel: operatorConfig.models.embedding,
    };
    const lang = checkLanguage(post, l1Config);
    if (lang.blocked) {
        return {
            l1: {
                passed: false,
                reason: "language",
                language: lang.detectedLang ?? undefined,
                dedupSkipped: true,
            },
            l2: { attempted: false, passed: false },
            l3: { attempted: false, scored: false, ragSkipped: true },
            verdict: "dropped_l1",
            elapsedMs: Date.now() - started,
        };
    }

    const l1: DryRunL1 = {
        passed: true,
        language: lang.detectedLang ?? undefined,
        dedupSkipped: true,
    };

    // ── L2 ── categorization via LLM
    const l2Req = buildL2Request(
        post,
        {
            model: operatorConfig.models.l2,
            truncateLimit: filtersConfig.layer2.truncate_limit,
            maxOutputTokens: filtersConfig.layer2.max_output_tokens,
        },
        deps.valuesFragments?.l2,
    );
    let l2Output: L2Output | null = null;
    let l2Error: string | undefined;
    try {
        const resp = await deps.ollama.chat(l2Req);
        const v = validateL2Output(resp.message.content, post);
        if (v.valid) {
            l2Output = v.data;
        } else {
            l2Error = v.error;
        }
    } catch (err) {
        l2Error = err instanceof Error ? err.message : String(err);
    }

    if (!l2Output) {
        return {
            l1,
            l2: { attempted: true, passed: false, error: l2Error },
            l3: { attempted: false, scored: false, ragSkipped: true },
            verdict: "errored",
            elapsedMs: Date.now() - started,
        };
    }

    const l2Passed = L2_PASS_CATEGORIES.has(l2Output.category);
    const l2: DryRunL2 = {
        attempted: true,
        passed: l2Passed,
        category: l2Output.category,
        sentiment: l2Output.sentiment,
        confidence: l2Output.confidence,
    };

    if (!l2Passed) {
        return {
            l1,
            l2,
            l3: { attempted: false, scored: false, ragSkipped: true },
            verdict: "dropped_l2",
            elapsedMs: Date.now() - started,
        };
    }

    // ── L3 ── relevance scoring (RAG context skipped)
    const interests = filtersConfig.layer3.interests as InterestsConfig;
    const l3Req = buildL3Request(
        post,
        interests,
        {
            model: operatorConfig.models.l3,
            truncateLimit: filtersConfig.layer3.truncate_limit,
            maxOutputTokens: filtersConfig.layer3.max_output_tokens,
        },
        undefined,
        deps.valuesFragments?.l3,
    );
    let l3Output: L3Output | null = null;
    let l3Error: string | undefined;
    try {
        const resp = await deps.ollama.chat(l3Req);
        const v = validateL3Output(resp.message.content, post);
        if (v.valid) {
            l3Output = v.data;
        } else {
            l3Error = v.error;
        }
    } catch (err) {
        l3Error = err instanceof Error ? err.message : String(err);
    }

    if (!l3Output) {
        return {
            l1,
            l2,
            l3: { attempted: true, scored: false, ragSkipped: true, error: l3Error },
            verdict: "errored",
            elapsedMs: Date.now() - started,
        };
    }

    const shown = l3Output.relevance >= filtersConfig.layer3.relevance_threshold;
    return {
        l1,
        l2,
        l3: {
            attempted: true,
            scored: true,
            relevance: l3Output.relevance,
            summary: l3Output.summary,
            reason: l3Output.reason,
            ragSkipped: true,
        },
        verdict: shown ? "shown" : "quarantined",
        elapsedMs: Date.now() - started,
    };
}
