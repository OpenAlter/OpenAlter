// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 0 — Config Extension Tests
 * 6 tests covering DockerConfigSchema, SchedulerConfig adapter enum,
 * and OperatorConfig integration with docker section.
 */

import { describe, it, expect } from "vitest";

import {
    DockerConfigSchema,
    OperatorConfigSchema,
    SchedulerConfigSchema,
} from "../../src/config/schemas.js";
import type { DockerConfig } from "../../src/config/schemas.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal valid OperatorConfig input (Shell 1 required sections) */
const MINIMAL_OPERATOR = { security: {}, models: {}, dashboard: {} };

// ===========================================================================
// DockerConfigSchema
// ===========================================================================

describe("Shell 14 — DockerConfigSchema", () => {
    it("Test #1: parses valid config with all fields", () => {
        const result = DockerConfigSchema.parse({
            scraper_image: "my-scraper:v2",
            scraper_network: "custom-net",
            container_name_prefix: "my-scraper",
            session_timeout_ms: 60000,
        });
        expect(result.scraper_image).toBe("my-scraper:v2");
        expect(result.scraper_network).toBe("custom-net");
        expect(result.container_name_prefix).toBe("my-scraper");
        expect(result.session_timeout_ms).toBe(60000);
    });

    it("Test #2: empty object uses all defaults", () => {
        const defaults = DockerConfigSchema.parse({});
        expect(defaults.scraper_image).toBe("openalter-scraper:latest");
        expect(defaults.scraper_network).toBe("openalter-scraper-net");
        expect(defaults.container_name_prefix).toBe("openalter-scraper");
        expect(defaults.session_timeout_ms).toBe(300000);
    });

    it("Test #3: session_timeout_ms < 30000 rejected", () => {
        const result = DockerConfigSchema.safeParse({
            session_timeout_ms: 29999,
        });
        expect(result.success).toBe(false);
    });

    it("Test #3b: session_timeout_ms > 3600000 rejected", () => {
        const result = DockerConfigSchema.safeParse({
            session_timeout_ms: 3600001,
        });
        expect(result.success).toBe(false);
    });

    it("Test #3c: session_timeout_ms boundary — 30000 accepted", () => {
        const result = DockerConfigSchema.parse({ session_timeout_ms: 30000 });
        expect(result.session_timeout_ms).toBe(30000);
    });

    it("Test #3d: session_timeout_ms boundary — 3600000 accepted", () => {
        const result = DockerConfigSchema.parse({ session_timeout_ms: 3600000 });
        expect(result.session_timeout_ms).toBe(3600000);
    });

    it("Test #3e: session_timeout_ms float rejected", () => {
        const result = DockerConfigSchema.safeParse({
            session_timeout_ms: 60000.5,
        });
        expect(result.success).toBe(false);
    });
});

// ===========================================================================
// SchedulerConfig adapter enum extension
// ===========================================================================

describe("Shell 14 — SchedulerConfig adapter enum", () => {
    it("Test #4: adapter 'docker' accepted", () => {
        const result = SchedulerConfigSchema.safeParse({ adapter: "docker" });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.adapter).toBe("docker");
        }
    });

    it("Test #5a: adapter 'file' still works", () => {
        const result = SchedulerConfigSchema.safeParse({ adapter: "file" });
        expect(result.success).toBe(true);
    });

    it("Test #5b: adapter 'stdin' still works", () => {
        const result = SchedulerConfigSchema.safeParse({ adapter: "stdin" });
        expect(result.success).toBe(true);
    });

    it("Test #5c: adapter default is 'docker'", () => {
        const result = SchedulerConfigSchema.parse({});
        expect(result.adapter).toBe("docker");
    });

    it("Test #5d: adapter 'unknown_value' rejected", () => {
        const result = SchedulerConfigSchema.safeParse({ adapter: "unknown_value" });
        expect(result.success).toBe(false);
    });
});

// ===========================================================================
// OperatorConfig with docker section
// ===========================================================================

describe("Shell 14 — OperatorConfig docker integration", () => {
    it("Test #6a: OperatorConfig with docker section validates", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            docker: {
                scraper_image: "openalter-scraper:latest",
                session_timeout_ms: 120000,
            },
        });
        expect(result.docker.scraper_image).toBe("openalter-scraper:latest");
        expect(result.docker.session_timeout_ms).toBe(120000);
        // Partial fields get defaults
        expect(result.docker.scraper_network).toBe("openalter-scraper-net");
        expect(result.docker.container_name_prefix).toBe("openalter-scraper");
    });

    it("Test #6b: OperatorConfig without docker section uses defaults", () => {
        const result = OperatorConfigSchema.parse(MINIMAL_OPERATOR);
        expect(result.docker.scraper_image).toBe("openalter-scraper:latest");
        expect(result.docker.scraper_network).toBe("openalter-scraper-net");
        expect(result.docker.container_name_prefix).toBe("openalter-scraper");
        expect(result.docker.session_timeout_ms).toBe(300000);
    });

    it("Test #6c: existing Shell 13 engagement section still works alongside docker", () => {
        const result = OperatorConfigSchema.parse({
            ...MINIMAL_OPERATOR,
            engagement: { enabled: true, max_daily: 5 },
            docker: { scraper_image: "custom:v1" },
        });
        expect(result.engagement.enabled).toBe(true);
        expect(result.engagement.max_daily).toBe(5);
        expect(result.docker.scraper_image).toBe("custom:v1");
    });

    it("Test #6d: DockerConfig type is usable", () => {
        const config: DockerConfig = {
            scraper_image: "openalter-scraper:latest",
            scraper_network: "scraper-net",
            container_name_prefix: "openalter-scraper",
            session_timeout_ms: 300000,
        };
        expect(config.scraper_image).toBe("openalter-scraper:latest");
    });
});
