// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";

// ============================================================================
// OperatorConfig (operator.yaml)
// ============================================================================

// --- Network mode ---
export const NetworkModeEnum = z.enum(["local_only", "hybrid", "paranoid"]);

export const AllowedEndpointSchema = z.object({
    domain: z.string().min(1).max(253), // FQDN max length
    purpose: z.string().min(1).max(500),
});

// --- Security section ---
export const SecurityConfigSchema = z
    .object({
        network_mode: NetworkModeEnum.default("local_only"),
        allowed_endpoints: z.array(AllowedEndpointSchema).default([]),
    })
    .refine(
        (data) => {
            // allowed_endpoints is relevant ONLY in hybrid mode
            if (data.network_mode !== "hybrid" && data.allowed_endpoints.length > 0) {
                return false;
            }
            return true;
        },
        { message: "allowed_endpoints can only be set in hybrid network_mode" },
    )
    .refine(
        (data) => {
            // hybrid mode MUST have at least one endpoint
            if (data.network_mode === "hybrid" && data.allowed_endpoints.length === 0) {
                return false;
            }
            return true;
        },
        { message: "hybrid network_mode requires at least one allowed_endpoint" },
    );

// --- Models section ---
export const ModelsConfigSchema = z.object({
    l2: z.string().min(1).default("llama3.2:3b"),
    l3: z.string().min(1).default("llama3.1:8b"),
    l3_validator: z.string().min(1).nullable().default(null),
    embedding: z.string().min(1).default("nomic-embed-text"),
});

// --- Storage section (Shell 2 Module 1: Database Manager) ---
export const StorageConfigSchema = z.object({
    /** Database path. Used by: Shell 2 Module 1 (Database Manager) */
    db_path: z.string().default("data/openalter.db"),
}).default({});

// --- Performance section (Shell 2 Module 8: Pipeline Orchestrator) ---
export const PerformanceConfigSchema = z.object({
    /** Max parallel LLM calls within one layer. Used by: Shell 2 Module 8 */
    llm_concurrency: z.number().int().min(1).max(10).default(1),
    /** Shell 9: Master switch for multi-model cross-validation. Default: off (opt-in). */
    cross_validation: z.boolean().default(false),
}).default({});

// --- Ollama section (Shell 2 Module 3: OllamaClient) ---
export const OllamaConfigSchema = z.object({
    /** Ollama API base URL. Used by: Shell 2 Module 3 (OllamaClient) */
    base_url: z.string().url().default("http://127.0.0.1:11434"),
    /** Chat completion timeout in ms. CPU inference on 3B–8B models needs 120–180s; GPU can drop to 30s. */
    timeout_chat_ms: z.number().int().min(1000).max(600000).default(180000),
    /** Embedding timeout in ms. Used by: Shell 2 Module 3 */
    timeout_embed_ms: z.number().int().min(1000).max(60000).default(10000),
}).default({});

// --- Dashboard section (SI-06: bind_address locked to 127.0.0.1) ---
export const DashboardConfigSchema = z.object({
    bind_address: z.literal("127.0.0.1").default("127.0.0.1"),
    port: z.number().int().min(1024).max(65535).default(3847),
});

// --- Server section (Shell 3 Module 3: HTTP Server) ---
export const ServerConfigSchema = z.object({
    /** HTTP port. Used by: Shell 3 Module 3 (HTTP Server) */
    port: z.number().int().min(1024).max(65535).default(3000),
    /** Bind address. 127.0.0.1 = local only (secure default). 0.0.0.0 = all interfaces.
     *  Used by: Shell 3 Module 3 (HTTP Server)
     *  Security: §7 trust-boundaries — local_only default prevents remote access */
    host: z.string().default("127.0.0.1"),
    /** Bearer token for API auth. Empty string = auto-generate on first startup.
     *  Used by: Shell 3 Module 3 (Auth Middleware)
     *  Security: timingSafeEqual comparison, never logged in full */
    api_token: z.string().default(""),
    /** Allowed CORS origins. Empty array = same-origin only.
     *  Used by: Shell 3 Module 3 (CORS Middleware) */
    cors_origins: z.array(z.string()).default([]),
}).default({});

// --- Scheduler section ---
export const SchedulerConfigSchema = z.object({
    /** Enable automatic scheduling. false = server-only mode (manual trigger via API). */
    enabled: z.boolean().default(true),
    /** Interval between cycles in minutes. 0 = chain cycles back-to-back (continuous mode);
     *  the next cycle starts immediately after the previous one ends, subject to the
     *  min_cycle_interval_seconds floor below. */
    interval_minutes: z.number().int().min(0).max(1440).default(0),
    /** Floor on the gap between cycles in continuous mode. Prevents busy-looping when a
     *  cycle finishes in milliseconds (e.g. empty scrape). Applied as max(interval_minutes*60, this).
     *  Platform-neutral name; will become a per-platform default once multi-platform lands. */
    min_cycle_interval_seconds: z.number().int().min(0).max(3600).default(60),
    /** Hard upper bound on a single cycle's duration. When exceeded, an AbortSignal cancels
     *  the in-flight scrape and pipeline; the cycle is recorded as failed and the chain
     *  proceeds. Default 60 minutes is generous for slow hardware; bound 720m (12h) prevents
     *  accidental "infinity". */
    cycle_timeout_minutes: z.number().int().min(1).max(720).default(60),
    /** After this many consecutive failures the dashboard surfaces a "degraded" health
     *  warning. The scheduler keeps running with exponential backoff regardless — this is
     *  a soft warning threshold, not a stop condition. */
    max_consecutive_failures: z.number().int().min(1).max(100).default(3),
    /** Exponential backoff base in seconds. delay = min(base * 2^(failures-1), max). */
    backoff_base_seconds: z.number().int().min(1).max(3600).default(30),
    /** Cap on the exponential backoff delay in seconds. Default 1800s = 30min. */
    backoff_max_seconds: z.number().int().min(1).max(86400).default(1800),
    /** Hard-pause safety net: after this many consecutive failures, stop scheduling and
     *  require manual /resume. Default 50 ≈ 25 hours of broken state at the 30-min cap —
     *  long enough that no transient outage hits it, short enough that a permanently broken
     *  install (wrong API token, ollama uninstalled, disk full) eventually surfaces an alert. */
    hard_pause_failures: z.number().int().min(1).max(10000).default(50),
    /** Which scraper adapter to use. */
    adapter: z.enum(["file", "stdin", "docker"]).default("docker"),
}).default({});

// --- Scraper section (Shell 3 Module 1: Scraper Adapter) ---
export const ScraperFileAdapterSchema = z.object({
    /** Directory to watch for incoming NDJSON files.
     *  Used by: Shell 3 Module 1 (FileAdapter) */
    incoming_dir: z.string().default("data/incoming"),
    /** Directory for processed (moved) NDJSON files.
     *  Used by: Shell 3 Module 1 (FileAdapter) */
    processed_dir: z.string().default("data/processed"),
    /** Enable fs.watch on incoming_dir for real-time detection.
     *  false = poll-based (check at each scheduler interval).
     *  Used by: Shell 3 Module 1 (FileAdapter) */
    watch: z.boolean().default(false),
}).default({});

export const MediaDownloadConfigSchema = z.object({
    /** Scope of media download: none = URLs only; feed_only = shown posts only; all = every scraped post. */
    mode: z.enum(["none", "feed_only", "all"]).default("feed_only"),
    /** Which media types to download. Video adds significant bandwidth/disk cost. */
    types: z.array(z.enum(["image", "gif", "video"])).default(["image", "gif"]),
    /** Abort any single file exceeding this size (bytes). */
    max_bytes_per_file: z.number().int().positive().default(25 * 1024 * 1024),
    /** HARD disk ceiling for storage_dir contents. Seeded by on-startup `du` so restart can't erase quota. */
    max_total_bytes: z.number().int().positive().default(10 * 1024 * 1024 * 1024),
    /** In-memory queue cap. Overflow drops + logs (scrape bursts can't OOM the process). */
    max_queue_size: z.number().int().positive().default(1000),
    /** Max posts downloaded in parallel. */
    queue_concurrency: z.number().int().min(1).max(16).default(4),
    /** Max URLs per post in parallel. 1 = serial (recommended — most posts have 1-2 media). */
    per_post_concurrency: z.number().int().min(1).max(8).default(1),
    /** Retry count on transient errors (network / 5xx). 4xx errors never retry. Backoffs: 5s, 15s. */
    retries: z.number().int().min(0).max(5).default(2),
    /** Root directory for downloaded files. Per-post subdir: <storage_dir>/<post_id>/<i>.<ext>. */
    storage_dir: z.string().default("data/media"),
}).default({});

export type MediaDownloadConfig = z.infer<typeof MediaDownloadConfigSchema>;

export const ScraperConfigSchema = z.object({
    file_adapter: ScraperFileAdapterSchema,
    media_download: MediaDownloadConfigSchema,
}).default({});

// --- Values section (Shell 8: Values Engine) ---
const ValueItemSchema = z.string().min(1).max(200);

export const ValuesConfigSchema = z.object({
    epistemic: z.array(ValueItemSchema).max(10).default([]),
    deliberative: z.array(ValueItemSchema).max(10).default([]),
    ethical_boundaries: z.array(ValueItemSchema).max(10).default([]),
    communication: z.array(ValueItemSchema).max(10).default([]),
}).default({});

// --- Identity section (Shell 8: operator identity & values) ---
export const IdentityConfigSchema = z.object({
    /** Shell 15: Operator display name (used in engagement pipeline). */
    name: z.string().optional(),
    /**
     * Shell 17: Free-text operator persona injected into L3 prompts as a
     * <self_description> XML tag. Surfaces "who is the consumer of this
     * feed" context to the relevance scorer. Not sent to L2 (see D-15 of
     * the Shell 17 plan) and never reaches the comment engagement path.
     *
     * Security: flows through the values validator's forbidden-pattern
     * scrubber before compile — a self_description matching a prompt-
     * injection pattern is rejected wholesale, not embedded.
     */
    self_description: z.string().max(500).default(""),
    values: ValuesConfigSchema,
}).default({});

// --- Docker section (Shell 14: DockerScraperAdapter) ---
export const DockerConfigSchema = z.object({
    /** Docker image for scraper container. */
    scraper_image: z.string().default('openalter-scraper:latest'),
    /** Docker network for scraping sessions. */
    scraper_network: z.string().default('openalter-scraper-net'),
    /** Container name prefix (timestamp appended at runtime). */
    container_name_prefix: z.string().default('openalter-scraper'),
    /** Max session duration in ms. Min 30s, max 1h. */
    session_timeout_ms: z.number().int().min(30000).max(3600000).default(300000),
}).default({});

// --- Engagement section (Shell 13: Comment Engagement Pipeline) ---
export const EngagementConfigSchema = z.object({
    /** Master switch — default OFF. Operator must explicitly enable. */
    enabled: z.boolean().default(false),
    /** Max comments per 24h rolling window. Hardcoded ceiling: 50. */
    max_daily: z.number().int().min(1).max(50).default(10),
    /** Minimum L3 relevance score to trigger engagement pipeline (0.0–1.0). */
    threshold: z.number().min(0).max(1).default(0.8),
    /**
     * Free-text communication style for LLM prompt.
     * If empty, fallback to identity.values.communication joined as comma-separated string.
     */
    communication_style: z.string().max(500).default(''),
}).default({});

// --- Mobile API bridge (opt-in, Tailscale transport) ---
/**
 * Reject anything that isn't loopback or Tailscale CGNAT (100.64.0.0/10).
 * Deliberately strict: any other IP means the operator would be advertising
 * the mobile port on a routable network, which is not a supported deployment.
 */
function isAllowedMobileBindIp(ip: string): boolean {
    if (ip === "127.0.0.1" || ip === "::1") return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    // 100.64.0.0/10  ⇒  a == 100  &&  64 <= b <= 127
    return a === 100 && b >= 64 && b <= 127;
}

export const MobileRateLimitSchema = z.object({
    bucket_capacity: z.number().int().min(1).max(10000).default(60),
    refill_per_min: z.number().int().min(1).max(10000).default(40),
}).default({});

export const MobileConfigSchema = z.object({
    enabled: z.boolean().default(false),
    /** Tailscale CGNAT IP of this host. Required when enabled. Must be 100.64.0.0/10 or 127.0.0.1. */
    tailscale_interface_ip: z.string().default(""),
    /** Port used for the second (Tailscale) listener. Same port is also bound on 127.0.0.1 for the CLI. */
    port: z.number().int().min(1024).max(65535).default(3847),
    bcrypt_rounds: z.number().int().min(4).max(15).default(12),
    token_cache_ttl_sec: z.number().int().min(1).max(600).default(60),
    default_token_ttl_days: z.number().int().min(1).max(3650).default(90),
    rate_limit: MobileRateLimitSchema,
    pair_window_minutes: z.number().int().min(1).max(60).default(5),
    rotation_overlap_days: z.number().int().min(0).max(90).default(7),
}).default({});

// --- Onboarding section ---
export const OnboardingConfigSchema = z.object({
    /** ISO 8601 timestamp of most recent completed wizard run. null = never run. */
    completed_at: z.string().datetime({ offset: true }).nullable().default(null),
    /**
     * Primary field for multi-category support. Array of archetype IDs applied
     * during the most recent onboarding. Path A → ["blank"]. Path B → one of
     * ["imported-chatgpt"|"imported-claude"|"imported-other"]. Path C → 1+
     * category IDs (e.g. ["science-research", "technology"]).
     */
    archetype_ids: z.array(z.string().max(64)).default([]),
    /**
     * @deprecated Use archetype_ids. Kept for backward compatibility with
     * v0.4.0 and earlier instances. Writers MUST set both fields (this one
     * receives archetype_ids[0]). All reads MUST go through getArchetypeIds()
     * / getPrimaryArchetypeId() helpers in src/onboarding/archetype_ids.ts.
     */
    archetype_id: z.string().max(64).nullable().default(null),
    /** Diagnostic — which onboarding path produced the current profile. */
    path: z.enum(["A", "B", "C"]).nullable().default(null),
}).default({});

// --- Top-level OperatorConfig ---
export const OperatorConfigSchema = z.object({
    security: SecurityConfigSchema,
    models: ModelsConfigSchema,
    dashboard: DashboardConfigSchema,
    // Shell 2 extensions (all optional with defaults)
    storage: StorageConfigSchema,
    performance: PerformanceConfigSchema,
    ollama: OllamaConfigSchema,
    // Shell 3 extensions (all optional with defaults)
    server: ServerConfigSchema,
    scheduler: SchedulerConfigSchema,
    scraper: ScraperConfigSchema,
    // Shell 8 extensions (Values Engine)
    identity: IdentityConfigSchema,
    // Shell 13 extensions (Comment Engagement Pipeline)
    engagement: EngagementConfigSchema,
    // Shell 14 extensions (Docker Scraper Adapter)
    docker: DockerConfigSchema,
    // Shell 15: Mobile API bridge (opt-in)
    mobile: MobileConfigSchema,
    // Shell 17: Onboarding wizard state
    onboarding: OnboardingConfigSchema,
}).superRefine((config, ctx) => {
    if (config.security.network_mode === 'local_only' && config.server.host === '0.0.0.0') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["server", "host"],
            message: "server.host '0.0.0.0' conflicts with network_mode 'local_only'. Set host to '127.0.0.1' or change network_mode.",
        });
    }
    if (config.mobile.enabled) {
        const ip = config.mobile.tailscale_interface_ip.trim();
        if (!ip) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["mobile", "tailscale_interface_ip"],
                message: "mobile.tailscale_interface_ip is required when mobile.enabled is true. Set it to the host's Tailscale IP (100.64.x.x).",
            });
        } else if (!isAllowedMobileBindIp(ip)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["mobile", "tailscale_interface_ip"],
                message: `mobile.tailscale_interface_ip must be a Tailscale CGNAT address (100.64.0.0/10) or loopback; got '${ip}'. Never bind the mobile listener to a routable IP.`,
            });
        }
    }
});

// ============================================================================
// FiltersConfig (filters.yaml)
// ============================================================================

// --- Layer 1: keyword/account filtering ---
export const Layer1ConfigSchema = z.object({
    muted_accounts: z.array(z.string().min(1).max(255)).default([]),
    muted_keywords: z.array(z.string().min(1).max(500)).default([]),
    dedup_window_hours: z.number().int().min(1).max(720).default(48),
    // Shell 2 extensions (L1 Filter — Module 6)
    /** Cosine similarity threshold for dedup. Used by: Shell 2 Module 6 */
    dedup_threshold: z.number().min(0.5).max(1.0).default(0.95),
    /** Dedup comparison window in days. Used by: Shell 2 Module 6 */
    dedup_window_days: z.number().int().min(1).max(90).default(7),
    /** Enable language detection. Used by: Shell 2 Module 6 */
    language_detection: z.boolean().default(true),
    /** ISO 639-1 codes for allowed languages. Used by: Shell 2 Module 6 */
    allowed_languages: z.array(z.string().length(2)).default(["cs", "en", "sk"]),
});

// --- Layer 2: category classification ---
export const Layer2ConfigSchema = z.object({
    categories: z.object({
        filter_out: z.array(z.string().min(1).max(100)).default([]),
        pass_through: z.array(z.string().min(1).max(100)).default([]),
    }),
    model: z.string().min(1).default("llama3.2:3b"),
    threshold: z.number().min(0).max(1).default(0.5),
    // Shell 2 extensions (L2 Categorizer — Module 7)
    /** Max post text length before LLM. Used by: Shell 2 Module 4 (LLM Sanitizer) */
    truncate_limit: z.number().int().min(100).max(10000).default(2000),
    /** Max LLM output tokens (num_predict). Used by: Shell 2 Module 3 */
    max_output_tokens: z.number().int().min(50).max(2048).default(256),
});

// --- Layer 3: relevance scoring ---
export const InterestSchema = z.object({
    description: z.string().min(1).max(2000),
    weight: z.number().min(0).max(1).default(0.5),
    keywords: z.array(z.string().min(1).max(100)).default([]),
});

export const Layer3ConfigSchema = z.object({
    interests: z.record(z.string(), InterestSchema).default({}),
    relevance_threshold: z.number().min(0).max(1).default(0.3),
    model: z.string().min(1).default("llama3.1:8b"),
    rag_top_k: z.number().int().min(1).max(50).default(5),
    rag_token_budget: z.number().int().min(100).max(10000).default(800),
    // Shell 2 extensions (L3 Scorer — Module 7)
    /** Max post text length before LLM. Used by: Shell 2 Module 4 (LLM Sanitizer) */
    truncate_limit: z.number().int().min(100).max(50000).default(8000),
    /** Max LLM output tokens (num_predict). Used by: Shell 2 Module 3 */
    max_output_tokens: z.number().int().min(50).max(4096).default(512),
    /** Shell 9: Threshold for agreement/disagreement between primary and validator model.
     *  delta <= threshold = agreement. Default: 0.3 */
    disagreement_threshold: z.number().min(0).max(1).default(0.3),
});

// --- Top-level FiltersConfig ---
export const FiltersConfigSchema = z.object({
    layer1: Layer1ConfigSchema,
    layer2: Layer2ConfigSchema,
    layer3: Layer3ConfigSchema,
});

// ============================================================================
// PlatformsConfig (platforms.yaml)
// ============================================================================

// --- Auth section (per platform) ---
export const PlatformAuthSchema = z
    .object({
        session_cookie: z.string().optional(),
        api_token: z.string().optional(),
    })
    .catchall(z.string()); // allow unknown auth fields

// --- Proxy section (per platform) ---
export const PlatformProxySchema = z.object({
    url: z.string().url().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
});

// --- Scraping config (per platform) ---
export const ScrapingConfigSchema = z.object({
    enabled: z.boolean().default(true),
    interval_minutes: z.number().int().min(1).max(1440).default(15),
    max_posts_per_cycle: z.number().int().min(1).max(1000).default(100),
    selectors: z.record(z.string(), z.string()).default({}),
});

// --- Single platform config ---
export const PlatformConfigSchema = z.object({
    auth: PlatformAuthSchema.default({}),
    proxy: PlatformProxySchema.optional(),
    scraping: ScrapingConfigSchema.default({}),
});

// --- Top-level PlatformsConfig ---
export const PlatformsConfigSchema = z.record(
    z.string(), // platform name key
    PlatformConfigSchema,
);

// ============================================================================
// Type exports
// ============================================================================

export type OperatorConfig = z.infer<typeof OperatorConfigSchema>;
export type FiltersConfig = z.infer<typeof FiltersConfigSchema>;
export type PlatformsConfig = z.infer<typeof PlatformsConfigSchema>;
export type SecurityConfig = z.infer<typeof SecurityConfigSchema>;
export type NetworkMode = z.infer<typeof NetworkModeEnum>;
export type Interest = z.infer<typeof InterestSchema>;
export type PlatformConfig = z.infer<typeof PlatformConfigSchema>;
// Shell 2 type exports
export type StorageConfig = z.infer<typeof StorageConfigSchema>;
export type PerformanceConfig = z.infer<typeof PerformanceConfigSchema>;
export type OllamaConfig = z.infer<typeof OllamaConfigSchema>;
// Shell 3 type exports
export type ServerConfig = z.infer<typeof ServerConfigSchema>;
export type SchedulerConfig = z.infer<typeof SchedulerConfigSchema>;
export type ScraperConfig = z.infer<typeof ScraperConfigSchema>;
export type ScraperFileAdapterConfig = z.infer<typeof ScraperFileAdapterSchema>;
// Shell 8 type exports
export type ValuesConfig = z.infer<typeof ValuesConfigSchema>;
export type IdentityConfig = z.infer<typeof IdentityConfigSchema>;
// Shell 13 type exports
export type EngagementConfig = z.infer<typeof EngagementConfigSchema>;
// Shell 14 type exports
export type DockerConfig = z.infer<typeof DockerConfigSchema>;
// Shell 15 type exports (mobile bridge)
export type MobileConfig = z.infer<typeof MobileConfigSchema>;
export type MobileRateLimitConfig = z.infer<typeof MobileRateLimitSchema>;
