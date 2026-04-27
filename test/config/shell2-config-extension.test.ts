// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify as yamlStringify, parse as yamlParse } from "yaml";

import {
    OperatorConfigSchema,
    FiltersConfigSchema,
    StorageConfigSchema,
    PerformanceConfigSchema,
    OllamaConfigSchema,
} from "../../src/config/schemas.js";
import type {
    StorageConfig,
    PerformanceConfig,
    OllamaConfig,
} from "../../src/config/schemas.js";
import { DEFAULT_OPERATOR_CONFIG, DEFAULT_FILTERS_CONFIG } from "../../src/config/defaults.js";
import { ConfigManager } from "../../src/config/manager.js";

// ---------------------------------------------------------------------------
// Helpers — minimal valid inputs for top-level schemas that have required sections
// ---------------------------------------------------------------------------

/** Minimal valid OperatorConfig input (Shell 1 required sections provided as {}) */
const MINIMAL_OPERATOR = { security: {}, models: {}, dashboard: {} };

/** Minimal valid FiltersConfig input (Shell 1 required sections provided as {}) */
const MINIMAL_FILTERS = { layer1: {}, layer2: { categories: {} }, layer3: {} };

// ---------------------------------------------------------------------------
// Operator Config — Storage section
// ---------------------------------------------------------------------------

describe("OperatorConfig — storage section", () => {
    it("defaults: storage.db_path = 'data/openalter.db'", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.storage.db_path).toBe("data/openalter.db");
    });

    it("custom: storage.db_path override", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            storage: { db_path: "/custom/path.db" },
        });
        expect(result.storage.db_path).toBe("/custom/path.db");
    });
});

// ---------------------------------------------------------------------------
// Operator Config — Models section (existing — verify unchanged)
// ---------------------------------------------------------------------------

describe("OperatorConfig — models section", () => {
    it("defaults preserved from Shell 1", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.models.l2).toBe("llama3.2:3b");
        expect(result.models.l3).toBe("llama3.1:8b");
        expect(result.models.embedding).toBe("nomic-embed-text");
    });

    it("custom: models.l2 override preserves other defaults", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            models: { l2: "custom-model:tag" },
        });
        expect(result.models.l2).toBe("custom-model:tag");
        expect(result.models.l3).toBe("llama3.1:8b");
        expect(result.models.embedding).toBe("nomic-embed-text");
    });
});

// ---------------------------------------------------------------------------
// Operator Config — Ollama section
// ---------------------------------------------------------------------------

describe("OperatorConfig — ollama section", () => {
    it("defaults: ollama.base_url = localhost:11434", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.ollama.base_url).toBe("http://127.0.0.1:11434");
        expect(result.ollama.timeout_chat_ms).toBe(180000);
        expect(result.ollama.timeout_embed_ms).toBe(10000);
    });

    it("custom: ollama.base_url accepts valid URLs", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            ollama: { base_url: "http://192.168.1.100:11434" },
        });
        expect(result.ollama.base_url).toBe("http://192.168.1.100:11434");
        expect(result.ollama.timeout_chat_ms).toBe(180000);
    });

    it("invalid: ollama.base_url rejects non-URL", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            ollama: { base_url: "not-a-url" },
        });
        expect(result.success).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Operator Config — Performance section
// ---------------------------------------------------------------------------

describe("OperatorConfig — performance section", () => {
    it("defaults: performance.llm_concurrency = 1", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.performance.llm_concurrency).toBe(1);
    });

    it("invalid: concurrency 0 (min 1)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            performance: { llm_concurrency: 0 },
        });
        expect(result.success).toBe(false);
    });

    it("invalid: concurrency float (must be int)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            performance: { llm_concurrency: 1.5 },
        });
        expect(result.success).toBe(false);
    });

    it("valid: concurrency at max (10)", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            performance: { llm_concurrency: 10 },
        });
        expect(result.performance.llm_concurrency).toBe(10);
    });
});

// ---------------------------------------------------------------------------
// Filters Config — Layer 1 extensions
// ---------------------------------------------------------------------------

describe("FiltersConfig — layer1 extensions", () => {
    it("defaults: dedup_threshold = 0.95, dedup_window_days = 7", () => {
        const result = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(result.layer1.dedup_threshold).toBe(0.95);
        expect(result.layer1.dedup_window_days).toBe(7);
    });

    it("defaults: language_detection = true", () => {
        const result = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(result.layer1.language_detection).toBe(true);
    });

    it("defaults: allowed_languages = ['cs', 'en', 'sk']", () => {
        const result = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(result.layer1.allowed_languages).toEqual(["cs", "en", "sk"]);
    });

    it("custom: dedup_threshold override", () => {
        const result = FiltersConfigSchema.parse({
            ...MINIMAL_FILTERS,
            layer1: { dedup_threshold: 0.90 },
        });
        expect(result.layer1.dedup_threshold).toBe(0.90);
    });

    it("invalid: dedup_threshold too low (min 0.5)", () => {
        const result = FiltersConfigSchema.safeParse({
            ...MINIMAL_FILTERS,
            layer1: { dedup_threshold: 0.3 },
        });
        expect(result.success).toBe(false);
    });

    it("invalid: dedup_threshold > 1.0", () => {
        const result = FiltersConfigSchema.safeParse({
            ...MINIMAL_FILTERS,
            layer1: { dedup_threshold: 1.1 },
        });
        expect(result.success).toBe(false);
    });

    it("custom: language codes override", () => {
        const result = FiltersConfigSchema.parse({
            ...MINIMAL_FILTERS,
            layer1: { allowed_languages: ["en", "de", "fr"] },
        });
        expect(result.layer1.allowed_languages).toEqual(["en", "de", "fr"]);
    });

    it("invalid: language code wrong length (3 chars)", () => {
        const result = FiltersConfigSchema.safeParse({
            ...MINIMAL_FILTERS,
            layer1: { allowed_languages: ["eng"] },
        });
        expect(result.success).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Filters Config — Layer 2 extensions
// ---------------------------------------------------------------------------

describe("FiltersConfig — layer2 extensions", () => {
    it("defaults: truncate_limit = 2000, max_output_tokens = 256", () => {
        const result = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(result.layer2.truncate_limit).toBe(2000);
        expect(result.layer2.max_output_tokens).toBe(256);
    });

    it("custom: truncate_limit override", () => {
        const result = FiltersConfigSchema.parse({
            ...MINIMAL_FILTERS,
            layer2: { categories: {}, truncate_limit: 1500 },
        });
        expect(result.layer2.truncate_limit).toBe(1500);
    });

    it("invalid: truncate_limit too low (min 100)", () => {
        const result = FiltersConfigSchema.safeParse({
            ...MINIMAL_FILTERS,
            layer2: { categories: {}, truncate_limit: 50 },
        });
        expect(result.success).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Filters Config — Layer 3 extensions
// ---------------------------------------------------------------------------

describe("FiltersConfig — layer3 extensions", () => {
    it("defaults: truncate_limit = 8000, max_output_tokens = 512", () => {
        const result = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(result.layer3.truncate_limit).toBe(8000);
        expect(result.layer3.max_output_tokens).toBe(512);
    });

    it("custom: max_output_tokens override", () => {
        const result = FiltersConfigSchema.parse({
            ...MINIMAL_FILTERS,
            layer3: { max_output_tokens: 1024 },
        });
        expect(result.layer3.max_output_tokens).toBe(1024);
    });
});

// ---------------------------------------------------------------------------
// Cross-cutting
// ---------------------------------------------------------------------------

describe("Cross-cutting: backward compatibility", () => {
    it("partial override preserves existing Shell 1 + new fields", () => {
        const result = FiltersConfigSchema.parse({
            ...MINIMAL_FILTERS,
            layer1: {
                muted_accounts: ["@spam"],
                dedup_threshold: 0.85,
            },
        });
        // Shell 1 field preserved
        expect(result.layer1.muted_accounts).toEqual(["@spam"]);
        // New field overridden
        expect(result.layer1.dedup_threshold).toBe(0.85);
        // New field default
        expect(result.layer1.dedup_window_days).toBe(7);
        // Shell 1 field default
        expect(result.layer1.muted_keywords).toEqual([]);
    });

    it("full round-trip: parse → serialize → parse → deep equal", () => {
        const config = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            storage: { db_path: "/tmp/test.db" },
            performance: { llm_concurrency: 3 },
            ollama: {
                base_url: "http://10.0.0.1:11434",
                timeout_chat_ms: 60000,
                timeout_embed_ms: 5000,
            },
        });

        const yamlStr = yamlStringify(config);
        const parsed = yamlParse(yamlStr) as unknown;
        const reparsed = OperatorConfigSchema.parse(parsed);

        expect(reparsed).toEqual(config);
    });

    it("OperatorConfigSchema with minimal input returns complete object with ALL defaults", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);

        // Shell 1 sections present
        expect(result.security.network_mode).toBe("local_only");
        expect(result.models.l2).toBeDefined();
        expect(result.dashboard.bind_address).toBe("127.0.0.1");

        // Shell 2 sections present
        expect(result.storage.db_path).toBe("data/openalter.db");
        expect(result.performance.llm_concurrency).toBe(1);
        expect(result.ollama.base_url).toBe("http://127.0.0.1:11434");
        expect(result.ollama.timeout_chat_ms).toBe(180000);
        expect(result.ollama.timeout_embed_ms).toBe(10000);
    });

    it("DEFAULT_OPERATOR_CONFIG matches schema parse with minimal input", () => {
        const fromSchema = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(DEFAULT_OPERATOR_CONFIG).toEqual(fromSchema);
    });

    it("DEFAULT_FILTERS_CONFIG matches schema parse with minimal input", () => {
        const fromSchema = FiltersConfigSchema.parse(MINIMAL_FILTERS);
        expect(DEFAULT_FILTERS_CONFIG).toEqual(fromSchema);
    });
});

// ---------------------------------------------------------------------------
// Type exports verification
// ---------------------------------------------------------------------------

describe("Type exports", () => {
    it("StorageConfig type is usable", () => {
        const config: StorageConfig = { db_path: "test.db" };
        expect(config.db_path).toBe("test.db");
    });

    it("PerformanceConfig type is usable", () => {
        const config: PerformanceConfig = { llm_concurrency: 2 };
        expect(config.llm_concurrency).toBe(2);
    });

    it("OllamaConfig type is usable", () => {
        const config: OllamaConfig = {
            base_url: "http://localhost:11434",
            timeout_chat_ms: 30000,
            timeout_embed_ms: 10000,
        };
        expect(config.base_url).toBe("http://localhost:11434");
    });
});

// ---------------------------------------------------------------------------
// ConfigManager integration
// ---------------------------------------------------------------------------

describe("ConfigManager integration — new fields accessible", () => {
    let tmpDir: string;
    let manager: ConfigManager;

    beforeEach(async () => {
        tmpDir = await mkdtemp(path.join(tmpdir(), "shell2-cfg-"));
        await mkdir(path.join(tmpDir, "history"), { recursive: true });

        // Write Shell 1-style configs (WITHOUT new Shell 2 fields)
        await writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify({
                security: { network_mode: "local_only" },
                models: { l2: "llama3.2:3b", l3: "llama3.1:8b", embedding: "nomic-embed-text" },
                dashboard: { bind_address: "127.0.0.1", port: 3847 },
            }),
        );
        await writeFile(
            path.join(tmpDir, "filters.yaml"),
            yamlStringify({
                layer1: { muted_accounts: [], muted_keywords: [] },
                layer2: { categories: { filter_out: [], pass_through: [] }, model: "llama3.2:3b", threshold: 0.5 },
                layer3: { interests: {}, relevance_threshold: 0.3, model: "llama3.1:8b", rag_top_k: 5, rag_token_budget: 800 },
            }),
        );
        await writeFile(
            path.join(tmpDir, "platforms.yaml"),
            yamlStringify({}),
        );

        manager = new ConfigManager(tmpDir);
        await manager.loadAll();
    });

    afterEach(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    it("getOperatorConfig() returns new fields with defaults from Shell 1-style YAML", () => {
        const op = manager.getOperatorConfig();
        expect(op.storage.db_path).toBe("data/openalter.db");
        expect(op.performance.llm_concurrency).toBe(1);
        expect(op.ollama.base_url).toBe("http://127.0.0.1:11434");
        expect(op.ollama.timeout_chat_ms).toBe(180000);
        expect(op.ollama.timeout_embed_ms).toBe(10000);
    });

    it("getFiltersConfig() returns new fields with defaults from Shell 1-style YAML", () => {
        const filters = manager.getFiltersConfig();
        expect(filters.layer1.dedup_threshold).toBe(0.95);
        expect(filters.layer1.dedup_window_days).toBe(7);
        expect(filters.layer1.language_detection).toBe(true);
        expect(filters.layer1.allowed_languages).toEqual(["cs", "en", "sk"]);
        expect(filters.layer2.truncate_limit).toBe(2000);
        expect(filters.layer2.max_output_tokens).toBe(256);
        expect(filters.layer3.truncate_limit).toBe(8000);
        expect(filters.layer3.max_output_tokens).toBe(512);
    });
});
