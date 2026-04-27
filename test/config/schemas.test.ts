// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import { parse as yamlParse } from "yaml";
import {
    OperatorConfigSchema,
    FiltersConfigSchema,
    PlatformsConfigSchema,
    SecurityConfigSchema,
    DashboardConfigSchema,
    ModelsConfigSchema,
    Layer1ConfigSchema,
    Layer2ConfigSchema,
    Layer3ConfigSchema,
    InterestSchema,
    PlatformConfigSchema,
    PlatformAuthSchema,
    PlatformProxySchema,
    ScrapingConfigSchema,
    NetworkModeEnum,
} from "../../src/config/schemas.js";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "../../src/config/defaults.js";

// ============================================================================
// OperatorConfig
// ============================================================================
describe("OperatorConfig — valid data", () => {
    it("accepts DEFAULT_OPERATOR_CONFIG", () => {
        const result = OperatorConfigSchema.safeParse(DEFAULT_OPERATOR_CONFIG);
        expect(result.success).toBe(true);
    });

    it("accepts minimal config (defaults fill in)", () => {
        const result = OperatorConfigSchema.safeParse({
            security: {},
            models: {},
            dashboard: {},
        });
        expect(result.success).toBe(true);
    });

    it("accepts hybrid mode with endpoints", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: {
                network_mode: "hybrid",
                allowed_endpoints: [
                    { domain: "api.anthropic.com", purpose: "Cloud LLM (Claude)" },
                    { domain: "api.openai.com", purpose: "Cloud LLM (OpenAI)" },
                ],
            },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts paranoid mode with empty endpoints", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: {
                network_mode: "paranoid",
                allowed_endpoints: [],
            },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts all models customized", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            models: {
                l2: "mistral:7b",
                l3: "codellama:13b",
                l3_validator: "llama3.1:70b",
                embedding: "mxbai-embed-large",
            },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });
});

describe("OperatorConfig — invalid data", () => {
    it("rejects unknown network_mode", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: { network_mode: "stealth", allowed_endpoints: [] },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects hybrid without endpoints (refine error)", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: { network_mode: "hybrid", allowed_endpoints: [] },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects local_only with endpoints (refine error)", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: {
                network_mode: "local_only",
                allowed_endpoints: [
                    { domain: "api.anthropic.com", purpose: "sneaky" },
                ],
            },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects dashboard bind_address 0.0.0.0 (SI-06)", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            dashboard: { bind_address: "0.0.0.0", port: 3847 },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects dashboard bind_address other IP (SI-06)", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            dashboard: { bind_address: "192.168.1.1", port: 3847 },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects port 0", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            dashboard: { bind_address: "127.0.0.1", port: 0 },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects privileged port 80", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            dashboard: { bind_address: "127.0.0.1", port: 80 },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects empty model name", () => {
        const config = {
            ...DEFAULT_OPERATOR_CONFIG,
            models: { ...DEFAULT_OPERATOR_CONFIG.models, l2: "" },
        };
        const result = OperatorConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });
});

// ============================================================================
// FiltersConfig
// ============================================================================
describe("FiltersConfig — valid data", () => {
    it("accepts DEFAULT_FILTERS_CONFIG", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
    });

    it("accepts config with muted accounts", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer1: {
                ...DEFAULT_FILTERS_CONFIG.layer1,
                muted_accounts: ["spammer1", "bot42"],
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts config with categories", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer2: {
                ...DEFAULT_FILTERS_CONFIG.layer2,
                categories: {
                    filter_out: ["spam", "crypto"],
                    pass_through: ["breaking_news"],
                },
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts config with interests", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: {
                ...DEFAULT_FILTERS_CONFIG.layer3,
                interests: {
                    ai_safety: {
                        description: "AI alignment and safety research",
                        weight: 0.8,
                        keywords: ["alignment", "interpretability"],
                    },
                },
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts empty interests (new operator)", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: { ...DEFAULT_FILTERS_CONFIG.layer3, interests: {} },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts empty muted lists", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer1: {
                ...DEFAULT_FILTERS_CONFIG.layer1,
                muted_accounts: [],
                muted_keywords: [],
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts threshold edge value 0.0", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: { ...DEFAULT_FILTERS_CONFIG.layer3, relevance_threshold: 0.0 },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });

    it("accepts threshold edge value 1.0", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: { ...DEFAULT_FILTERS_CONFIG.layer3, relevance_threshold: 1.0 },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
    });
});

describe("FiltersConfig — invalid data", () => {
    it("rejects threshold above 1", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: { ...DEFAULT_FILTERS_CONFIG.layer3, relevance_threshold: 1.5 },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects threshold below 0", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: { ...DEFAULT_FILTERS_CONFIG.layer3, relevance_threshold: -0.1 },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects empty keyword string in array", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer1: { ...DEFAULT_FILTERS_CONFIG.layer1, muted_keywords: [""] },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects interest without description", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: {
                ...DEFAULT_FILTERS_CONFIG.layer3,
                interests: { x: { weight: 0.5 } },
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects interest weight above 1", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: {
                ...DEFAULT_FILTERS_CONFIG.layer3,
                interests: { x: { description: "test", weight: 2.0 } },
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });

    it("rejects dedup_window_hours 0", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer1: { ...DEFAULT_FILTERS_CONFIG.layer1, dedup_window_hours: 0 },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(false);
    });
});

// ============================================================================
// PlatformsConfig
// ============================================================================
describe("PlatformsConfig — valid data", () => {
    it("accepts empty config (fresh install)", () => {
        const result = PlatformsConfigSchema.safeParse({});
        expect(result.success).toBe(true);
    });

    it("accepts DEFAULT_PLATFORMS_CONFIG", () => {
        const result = PlatformsConfigSchema.safeParse(DEFAULT_PLATFORMS_CONFIG);
        expect(result.success).toBe(true);
    });

    it("accepts twitter with auth", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { auth: { session_cookie: "encrypted_ref" } },
        });
        expect(result.success).toBe(true);
    });

    it("accepts twitter with proxy", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { proxy: { url: "http://proxy:8080" } },
        });
        expect(result.success).toBe(true);
    });

    it("accepts two platforms", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: {
                auth: { session_cookie: "enc_abc" },
                scraping: { interval_minutes: 15 },
            },
            youtube: {
                auth: { api_token: "enc_xyz" },
                scraping: { interval_minutes: 30 },
            },
        });
        expect(result.success).toBe(true);
    });

    it("accepts platform without auth (RSS)", () => {
        const result = PlatformsConfigSchema.safeParse({
            rss: { scraping: { interval_minutes: 60 } },
        });
        expect(result.success).toBe(true);
    });

    it("accepts custom selectors", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: {
                scraping: { selectors: { tweet: "article[data-testid]" } },
            },
        });
        expect(result.success).toBe(true);
    });
});

describe("PlatformsConfig — invalid data", () => {
    it("rejects invalid proxy URL", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { proxy: { url: "not-a-url" } },
        });
        expect(result.success).toBe(false);
    });

    it("rejects interval_minutes 0", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { scraping: { interval_minutes: 0 } },
        });
        expect(result.success).toBe(false);
    });

    it("rejects interval_minutes over 1440", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { scraping: { interval_minutes: 2000 } },
        });
        expect(result.success).toBe(false);
    });

    it("rejects max_posts_per_cycle 0", () => {
        const result = PlatformsConfigSchema.safeParse({
            twitter: { scraping: { max_posts_per_cycle: 0 } },
        });
        expect(result.success).toBe(false);
    });
});

// ============================================================================
// YAML round-trip tests
// ============================================================================
describe("YAML round-trip", () => {
    it("operator YAML → parse → validate", () => {
        const yaml = `
security:
  network_mode: local_only
  allowed_endpoints: []
models:
  l2: "llama3.2:3b"
  l3: "llama3.1:8b"
  l3_validator: null
  embedding: "nomic-embed-text"
dashboard:
  bind_address: "127.0.0.1"
  port: 3847
`;
        const parsed = yamlParse(yaml);
        const result = OperatorConfigSchema.safeParse(parsed);
        expect(result.success).toBe(true);
    });

    it("filters YAML → parse → validate", () => {
        const yaml = `
layer1:
  muted_accounts: ["spammer"]
  muted_keywords: ["shill"]
  dedup_window_hours: 48
layer2:
  categories:
    filter_out: ["spam"]
    pass_through: ["news"]
  model: "llama3.2:3b"
  threshold: 0.5
layer3:
  interests:
    ai_safety:
      description: "AI alignment research"
      weight: 0.8
      keywords: ["alignment"]
  relevance_threshold: 0.3
  model: "llama3.1:8b"
  rag_top_k: 5
  rag_token_budget: 800
`;
        const parsed = yamlParse(yaml);
        const result = FiltersConfigSchema.safeParse(parsed);
        expect(result.success).toBe(true);
    });

    it("platforms YAML → parse → validate", () => {
        const yaml = `
twitter:
  auth:
    session_cookie: "encrypted_cookie_ref"
  scraping:
    enabled: true
    interval_minutes: 15
    max_posts_per_cycle: 100
    selectors:
      tweet: "article[data-testid]"
youtube:
  auth:
    api_token: "encrypted_token_ref"
  scraping:
    interval_minutes: 30
`;
        const parsed = yamlParse(yaml);
        const result = PlatformsConfigSchema.safeParse(parsed);
        expect(result.success).toBe(true);
    });

    it("invalid YAML syntax → parse error (Zod never runs)", () => {
        const badYaml = `
security:
  network_mode: local_only
  items:
    - valid
    - [unterminated bracket
`;
        expect(() => yamlParse(badYaml)).toThrow();
    });

    it("valid YAML, invalid schema → Zod error", () => {
        const yaml = `
security:
  network_mode: "stealth"
models:
  l2: "llama3.2:3b"
dashboard:
  bind_address: "127.0.0.1"
  port: 3847
`;
        const parsed = yamlParse(yaml);
        const result = OperatorConfigSchema.safeParse(parsed);
        expect(result.success).toBe(false);
    });
});

// ============================================================================
// Guardian whitelist path tests (§6.2 and §6.3)
// ============================================================================
describe("Guardian whitelist — allowed paths (§6.2)", () => {
    it("filters.yaml > layer1.muted_accounts exists in schema", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.layer1.muted_accounts).toBeDefined();
            expect(Array.isArray(result.data.layer1.muted_accounts)).toBe(true);
        }
    });

    it("filters.yaml > layer1.muted_keywords exists in schema", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.layer1.muted_keywords).toBeDefined();
            expect(Array.isArray(result.data.layer1.muted_keywords)).toBe(true);
        }
    });

    it("filters.yaml > layer2.categories.filter_out exists in schema", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.layer2.categories.filter_out).toBeDefined();
            expect(Array.isArray(result.data.layer2.categories.filter_out)).toBe(true);
        }
    });

    it("filters.yaml > layer2.categories.pass_through exists in schema", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.layer2.categories.pass_through).toBeDefined();
            expect(Array.isArray(result.data.layer2.categories.pass_through)).toBe(true);
        }
    });

    it("filters.yaml > layer3.interests.* exists in schema", () => {
        const config = {
            ...DEFAULT_FILTERS_CONFIG,
            layer3: {
                ...DEFAULT_FILTERS_CONFIG.layer3,
                interests: {
                    ai_safety: {
                        description: "Test interest",
                        weight: 0.5,
                        keywords: [],
                    },
                },
            },
        };
        const result = FiltersConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.layer3.interests).toBeDefined();
            expect(result.data.layer3.interests["ai_safety"]).toBeDefined();
        }
    });

    it("filters.yaml > layer3.relevance_threshold exists in schema", () => {
        const result = FiltersConfigSchema.safeParse(DEFAULT_FILTERS_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(typeof result.data.layer3.relevance_threshold).toBe("number");
        }
    });
});

describe("Guardian whitelist — denied paths (§6.3)", () => {
    it("operator.yaml > security.* maps to SecurityConfigSchema", () => {
        const result = OperatorConfigSchema.safeParse(DEFAULT_OPERATOR_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.security).toBeDefined();
            expect(result.data.security.network_mode).toBeDefined();
        }
    });

    it("operator.yaml > models.* maps to ModelsConfigSchema", () => {
        const result = OperatorConfigSchema.safeParse(DEFAULT_OPERATOR_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.models).toBeDefined();
            expect(result.data.models.l2).toBeDefined();
        }
    });

    it("operator.yaml > dashboard.* maps to DashboardConfigSchema", () => {
        const result = OperatorConfigSchema.safeParse(DEFAULT_OPERATOR_CONFIG);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.dashboard).toBeDefined();
            expect(result.data.dashboard.bind_address).toBe("127.0.0.1");
        }
    });

    it("platforms.yaml > *.auth.* maps to PlatformAuthSchema", () => {
        const config = {
            twitter: {
                auth: { session_cookie: "enc_ref" },
                scraping: { enabled: true },
            },
        };
        const result = PlatformsConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data["twitter"].auth).toBeDefined();
            expect(result.data["twitter"].auth.session_cookie).toBe("enc_ref");
        }
    });

    it("platforms.yaml > *.proxy.* maps to PlatformProxySchema", () => {
        const config = {
            twitter: {
                proxy: { url: "http://proxy:8080" },
                scraping: { enabled: true },
            },
        };
        const result = PlatformsConfigSchema.safeParse(config);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data["twitter"].proxy).toBeDefined();
            expect(result.data["twitter"].proxy?.url).toBe("http://proxy:8080");
        }
    });
});
