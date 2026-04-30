// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 0 — Config Extension Tests
 * 22 tests covering ServerConfig, SchedulerConfig, ScraperConfig,
 * cross-validation (host vs network_mode), round-trip, and ConfigManager integration.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify as yamlStringify } from "yaml";

import {
    OperatorConfigSchema,
    ServerConfigSchema,
    SchedulerConfigSchema,
    ScraperConfigSchema,
    ScraperFileAdapterSchema,
} from "../../src/config/schemas.js";
import type {
    ServerConfig,
    SchedulerConfig,
    ScraperConfig,
    ScraperFileAdapterConfig,
} from "../../src/config/schemas.js";
import { ConfigManager } from "../../src/config/manager.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal valid OperatorConfig input (Shell 1 required sections) */
const MINIMAL_OPERATOR = { security: {}, models: {}, dashboard: {} };

// ===========================================================================
// Server section defaults
// ===========================================================================

describe("OperatorConfig — server section", () => {
    it("Test #2: empty parse defaults — server", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.server.port).toBe(3000);
        expect(result.server.host).toBe("127.0.0.1");
        expect(result.server.api_token).toBe("");
        expect(result.server.cors_origins).toEqual([]);
    });

    it("Test #5: custom server port", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            server: { port: 8080 },
        });
        expect(result.server.port).toBe(8080);
        // Other fields retain defaults
        expect(result.server.host).toBe("127.0.0.1");
        expect(result.server.api_token).toBe("");
    });

    it("Test #8: invalid port — too low (80)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            server: { port: 80 },
        });
        expect(result.success).toBe(false);
    });

    it("Test #9: invalid port — too high (70000)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            server: { port: 70000 },
        });
        expect(result.success).toBe(false);
    });

    it("Test #10: invalid port — float (3000.5)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            server: { port: 3000.5 },
        });
        expect(result.success).toBe(false);
    });
});

// ===========================================================================
// Scheduler section defaults
// ===========================================================================

describe("OperatorConfig — scheduler section", () => {
    it("Test #3: empty parse defaults — scheduler", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.scheduler.enabled).toBe(true);
        // Continuous mode by default — chains cycles back-to-back (subject to
        // min_cycle_interval_seconds floor).
        expect(result.scheduler.interval_minutes).toBe(0);
        expect(result.scheduler.min_cycle_interval_seconds).toBe(60);
        expect(result.scheduler.cycle_timeout_minutes).toBe(60);
        expect(result.scheduler.max_consecutive_failures).toBe(3);
        expect(result.scheduler.backoff_base_seconds).toBe(30);
        expect(result.scheduler.backoff_max_seconds).toBe(1800);
        expect(result.scheduler.hard_pause_failures).toBe(50);
        expect(result.scheduler.adapter).toBe("docker");
    });

    it("Test #6: custom scheduler interval", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            scheduler: { interval_minutes: 60 },
        });
        expect(result.scheduler.interval_minutes).toBe(60);
        expect(result.scheduler.enabled).toBe(true); // default
    });

    it("Test #7: custom adapter stdin", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            scheduler: { adapter: "stdin" },
        });
        expect(result.scheduler.adapter).toBe("stdin");
    });

    it("Test #11: invalid adapter value ('twitter')", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            scheduler: { adapter: "twitter" },
        });
        expect(result.success).toBe(false);
    });

    it("Test #12: interval_minutes: 0 is valid (continuous mode)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            scheduler: { interval_minutes: 0 },
        });
        expect(result.success).toBe(true);
    });

    it("Test #12b: invalid interval — negative", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            scheduler: { interval_minutes: -1 },
        });
        expect(result.success).toBe(false);
    });

    it("Test #13: invalid interval — too high (2000)", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            scheduler: { interval_minutes: 2000 },
        });
        expect(result.success).toBe(false);
    });

    it("Test #14: invalid max_consecutive_failures — zero", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            scheduler: { max_consecutive_failures: 0 },
        });
        expect(result.success).toBe(false);
    });
});

// ===========================================================================
// Scraper section defaults
// ===========================================================================

describe("OperatorConfig — scraper section", () => {
    it("Test #4: empty parse defaults — scraper", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.scraper.file_adapter.incoming_dir).toBe("data/incoming");
        expect(result.scraper.file_adapter.processed_dir).toBe("data/processed");
        expect(result.scraper.file_adapter.watch).toBe(false);
    });
});

// ===========================================================================
// Cross-validation: server.host vs network_mode
// ===========================================================================

describe("OperatorConfig — cross-validation", () => {
    it("Test #15: rejects host 0.0.0.0 with local_only network_mode", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            security: { network_mode: "local_only" },
            server: { host: "0.0.0.0" },
        });
        expect(result.success).toBe(false);
    });

    it("Test #16: allows host 0.0.0.0 with hybrid network_mode", () => {
        const result = OperatorConfigSchema.safeParse({
            ...MINIMAL_OPERATOR,
            security: {
                network_mode: "hybrid",
                allowed_endpoints: [{ domain: "example.com", purpose: "test" }],
            },
            server: { host: "0.0.0.0" },
        });
        expect(result.success).toBe(true);
    });
});

// ===========================================================================
// Backward compatibility & round-trip
// ===========================================================================

describe("OperatorConfig — backward compatibility & round-trip", () => {
    it("Test #17: Shell 1/2 config without Shell 3 fields parses with defaults", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            storage: { db_path: "data/openalter.db" },
            performance: { llm_concurrency: 1 },
        });
        // Shell 3 fields filled with defaults
        expect(result.server.port).toBe(3000);
        expect(result.scheduler.enabled).toBe(true);
        expect(result.scraper.file_adapter.incoming_dir).toBe("data/incoming");
    });

    it("Test #18: config round-trip preserves all fields", () => {
        const full = {
            ...MINIMAL_OPERATOR,
            server: { port: 8080 },
            scheduler: { interval_minutes: 60 },
            scraper: { file_adapter: { watch: true } },
        };
        const parsed1 = OperatorConfigSchema.parse(full);
        const serialized = JSON.parse(JSON.stringify(parsed1));
        const parsed2 = OperatorConfigSchema.parse(serialized);
        expect(parsed2.server.port).toBe(8080);
        expect(parsed2.scheduler.interval_minutes).toBe(60);
        expect(parsed2.scraper.file_adapter.watch).toBe(true);
    });
});

// ===========================================================================
// Type exports
// ===========================================================================

describe("Shell 3 type exports", () => {
    it("Test #19: type exports exist and are usable", () => {
        const server: ServerConfig = {
            port: 3000,
            host: "127.0.0.1",
            api_token: "",
            cors_origins: [],
        };
        expect(server.port).toBe(3000);

        const scheduler: SchedulerConfig = {
            enabled: true,
            interval_minutes: 30,
            max_consecutive_failures: 3,
            adapter: "file",
        };
        expect(scheduler.enabled).toBe(true);

        const scraper: ScraperConfig = {
            file_adapter: {
                incoming_dir: "data/incoming",
                processed_dir: "data/processed",
                watch: false,
            },
        };
        expect(scraper.file_adapter.incoming_dir).toBe("data/incoming");

        const fileAdapter: ScraperFileAdapterConfig = {
            incoming_dir: "data/incoming",
            processed_dir: "data/processed",
            watch: false,
        };
        expect(fileAdapter.watch).toBe(false);
    });
});

// ===========================================================================
// ConfigManager integration
// ===========================================================================

describe("ConfigManager integration — Shell 3 fields", () => {
    let tmpDir: string;
    let manager: ConfigManager;

    beforeEach(async () => {
        tmpDir = await mkdtemp(path.join(tmpdir(), "shell3-cfg-"));
        await mkdir(path.join(tmpDir, "history"), { recursive: true });

        // Write Shell 1-style config (WITHOUT Shell 3 fields)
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

    it("Test #20: ConfigManager — server defaults", () => {
        const op = manager.getOperatorConfig();
        expect(op.server.port).toBe(3000);
        expect(op.server.host).toBe("127.0.0.1");
        expect(op.server.api_token).toBe("");
    });

    it("Test #21: ConfigManager — scheduler defaults", () => {
        const op = manager.getOperatorConfig();
        expect(op.scheduler.enabled).toBe(true);
        expect(op.scheduler.interval_minutes).toBe(0);
        expect(op.scheduler.max_consecutive_failures).toBe(3);
        expect(op.scheduler.adapter).toBe("docker");
    });

    it("Test #22: ConfigManager — scraper defaults", () => {
        const op = manager.getOperatorConfig();
        expect(op.scraper.file_adapter.incoming_dir).toBe("data/incoming");
        expect(op.scraper.file_adapter.processed_dir).toBe("data/processed");
        expect(op.scraper.file_adapter.watch).toBe(false);
    });
});
