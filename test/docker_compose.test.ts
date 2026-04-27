// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 M2 — Docker Compose + Scripts Tests
 *
 * Covers:
 * #1: docker-compose.yml has required services (ollama + openalter)
 * #2: docker-compose.yml defines persistent volumes
 * #3: OLLAMA_URL env var overrides config in ConfigManager
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import * as path from "node:path";

// ── docker-compose.yml structural tests ──────────────────

describe("Shell 15 M2: docker-compose.yml", () => {
    const composePath = path.join(process.cwd(), "docker-compose.yml");
    const content = readFileSync(composePath, "utf-8");
    const compose = yamlParse(content) as {
        version: string;
        services: Record<string, Record<string, unknown>>;
        volumes: Record<string, unknown>;
    };

    // Test #1: Required services
    it("#1: has required services: ollama and openalter", () => {
        expect(compose.services).toHaveProperty("ollama");
        expect(compose.services).toHaveProperty("openalter");

        // Verify ollama image
        const ollama = compose.services.ollama;
        expect(ollama.image).toBe("ollama/ollama:latest");

        // Verify openalter depends on ollama
        const openalter = compose.services.openalter;
        expect(openalter.depends_on).toContain("ollama");

        // Verify OLLAMA_URL env var is set
        const env = openalter.environment as string[];
        expect(env).toContain("OLLAMA_URL=http://ollama:11434");
    });

    // Test #2: Persistent volumes
    it("#2: defines persistent volumes", () => {
        expect(compose.volumes).toHaveProperty("ollama_data");
        expect(compose.volumes).toHaveProperty("openalter_data");
    });

    // Verify healthcheck uses wget (alpine compat)
    // Container app listens on :3000 internally; host port 3847 is the external mapping.
    it("healthcheck uses wget (alpine compat)", () => {
        const openalter = compose.services.openalter;
        const healthcheck = openalter.healthcheck as {
            test: string[];
            interval: string;
            timeout: string;
            retries: number;
        };
        expect(healthcheck.test).toContain("wget");
        expect(healthcheck.test.some(s => s.includes("/health"))).toBe(true);
    });

    // Config directory mounted read-write: credentials.enc and config/history/ need to persist
    // writes from inside the container. operator.yaml / filters.yaml hot-edits also flow through
    // the same mount. This replaces an earlier read-only design.
    it("config directory is mounted and persists writes", () => {
        const openalter = compose.services.openalter;
        const volumes = openalter.volumes as string[];
        const configMount = volumes.find(v => typeof v === "string" && v.includes(":/app/config"));
        expect(configMount).toBeDefined();
        // Must NOT be :ro — credential store + history rotations require write access
        expect(configMount?.endsWith(":ro")).toBe(false);
    });
});

// ── OLLAMA_URL env override test ─────────────────────────

describe("Shell 15 M2: OLLAMA_URL env override", () => {
    const tmpConfigDir = path.join(process.cwd(), "test", ".tmp-m2-config");

    afterEach(() => {
        // Cleanup tmp config dir
        if (existsSync(tmpConfigDir)) {
            rmSync(tmpConfigDir, { recursive: true, force: true });
        }
        // Restore env
        delete process.env.OLLAMA_URL;
    });

    // Test #3: OLLAMA_URL override
    it("#3: OLLAMA_URL env var overrides ollama.base_url in config", async () => {
        // Create minimal config files in tmp dir
        mkdirSync(tmpConfigDir, { recursive: true });

        // Write minimal operator.yaml with default ollama URL
        const operatorConfig = {
            security: { network_mode: "local_only" },
            models: { l2: "llama3.2:3b", l3: "llama3.1:8b", embedding: "nomic-embed-text" },
            dashboard: { bind_address: "127.0.0.1", port: 3847 },
            ollama: { base_url: "http://127.0.0.1:11434" },
        };
        writeFileSync(
            path.join(tmpConfigDir, "operator.yaml"),
            yamlStringify(operatorConfig),
            "utf-8",
        );

        // Write minimal filters.yaml
        writeFileSync(
            path.join(tmpConfigDir, "filters.yaml"),
            yamlStringify({
                layer1: {},
                layer2: { categories: { filter_out: [], pass_through: [] } },
                layer3: {},
            }),
            "utf-8",
        );

        // Write minimal platforms.yaml
        writeFileSync(
            path.join(tmpConfigDir, "platforms.yaml"),
            yamlStringify({}),
            "utf-8",
        );

        // Set OLLAMA_URL env BEFORE importing ConfigManager
        process.env.OLLAMA_URL = "http://ollama:11434";

        // Dynamic import to pick up env var
        const { ConfigManager } = await import("../src/config/manager.js");
        const mgr = new ConfigManager(tmpConfigDir);
        await mgr.loadAll();

        const config = mgr.getOperatorConfig();
        expect(config.ollama.base_url).toBe("http://ollama:11434");
    });
});
