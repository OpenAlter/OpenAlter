// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Dashboard config allowlist — explicit whitelist of dot-path keys the
 * dashboard is permitted to read and write via PATCH /api/v1/config.
 *
 * Anything not listed here 403s by default. Mirrors the Guardian allowed-paths
 * pattern. Auth-sensitive and binding-critical fields (server.*, security.*,
 * storage.*, models.*, dashboard.*, docker.*) are intentionally absent and
 * stay CLI/YAML-only. `scraper.*` is CLI/YAML-only EXCEPT for the
 * `scraper.media_download.*` subtree, which the dashboard needs in order to
 * toggle media downloading on/off at runtime.
 *
 * Bounds mirror the Zod schema in src/config/schemas.ts — they exist here so
 * the dashboard can render appropriate input widgets without a second round
 * trip. The Zod schema is the source of truth; if the two drift, the
 * allowlist drift test catches it.
 */

export interface AllowlistEntry {
    /** Dot-path into OperatorConfig or FiltersConfig. First segment selects the
     *  target YAML file: paths starting with "filters." write to filters.yaml,
     *  everything else writes to operator.yaml. */
    path: string;
    label: string;
    /** One-line plain-English help text rendered under the label. Optional. */
    description?: string;
    /** Input placeholder — concrete example to show the shape of a valid value. */
    placeholder?: string;
    section: "mobile" | "scheduler" | "engagement" | "performance" | "ollama" | "identity" | "filters" | "scraper";
    kind: "bool" | "int" | "float" | "string" | "enum" | "string[]" | "enum[]";
    unit?: string;
    min?: number;
    max?: number;
    /** Per-item length cap for string[] fields (chip max length). */
    maxItemLength?: number;
    /** Soft cap on array length — surfaces in UI hint; Zod enforces the hard cap. */
    maxItems?: number;
    /** When false, the chip input preserves case (default: lowercase, matches existing filter chip behavior). */
    lowercase?: boolean;
    enumValues?: readonly string[];
    /**
     * True when the field is captured into a long-lived resource at startup
     * and cannot take effect via ConfigManager.reload() alone.
     *
     * ConfigManager.reload() replaces `this.operatorConfig` with the new
     * object — it does not mutate in place. Subsystems constructed at
     * startup with `operatorConfig.<section>` snapshots (scheduler, ollama
     * client, engagement, identity values, the mobile listener, the rate
     * limiter) hold the old reference and never see the update. Only fields
     * that are re-read through ConfigManager at the point of use hot-reload;
     * in practice that's just mobile.rate_limit.refill_per_min right now.
     */
    restartRequired: boolean;
}

export const DASHBOARD_WRITABLE_PATHS: readonly AllowlistEntry[] = [
    // ── Mobile bridge — binding-layer (restart required) ─────────────
    { path: "mobile.enabled",                label: "Enable mobile bridge",   section: "mobile", kind: "bool",   restartRequired: true },
    { path: "mobile.tailscale_interface_ip", label: "Tailscale interface IP", section: "mobile", kind: "string", restartRequired: true },
    { path: "mobile.port",                   label: "Mobile port",            section: "mobile", kind: "int", min: 1024, max: 65535, restartRequired: true },

    // ── Mobile bridge — runtime-read (hot-reload) ────────────────────
    { path: "mobile.default_token_ttl_days",     label: "Default token TTL",    section: "mobile", kind: "int", unit: "days",    min: 1, max: 3650,  restartRequired: true  },
    { path: "mobile.pair_window_minutes",        label: "Pairing window",       section: "mobile", kind: "int", unit: "min",     min: 1, max: 60,    restartRequired: true  },
    { path: "mobile.rotation_overlap_days",      label: "Rotation overlap cap", section: "mobile", kind: "int", unit: "days",    min: 0, max: 90,    restartRequired: true  },
    { path: "mobile.rate_limit.bucket_capacity", label: "Rate-limit burst",     section: "mobile", kind: "int",                  min: 1, max: 10000, restartRequired: true  },
    { path: "mobile.rate_limit.refill_per_min",  label: "Rate-limit refill",    section: "mobile", kind: "int", unit: "per min", min: 1, max: 10000, restartRequired: false },

    // ── Scheduler ───────────────────────────────────────────────────
    // restartRequired: true on all scheduler fields because ConfigManager replaces
    // the operator-config snapshot on update; the scheduler's deps.config
    // reference goes stale until the process restarts.
    { path: "scheduler.enabled",                       label: "Scheduler enabled",                section: "scheduler", kind: "bool",                          restartRequired: true },
    { path: "scheduler.interval_minutes",              label: "Cycle interval (0 = continuous)", section: "scheduler", kind: "int", unit: "min", min: 0, max: 1440, restartRequired: true },
    { path: "scheduler.min_cycle_interval_seconds",    label: "Min gap between cycles",           section: "scheduler", kind: "int", unit: "s",   min: 0, max: 3600, restartRequired: true },
    { path: "scheduler.cycle_timeout_minutes",         label: "Cycle timeout",                    section: "scheduler", kind: "int", unit: "min", min: 1, max: 720,  restartRequired: true },
    { path: "scheduler.max_consecutive_failures",      label: "Failures before degraded warning", section: "scheduler", kind: "int",              min: 1, max: 100,  restartRequired: true },
    { path: "scheduler.backoff_base_seconds",          label: "Backoff base",                     section: "scheduler", kind: "int", unit: "s",   min: 1, max: 3600, restartRequired: true },
    { path: "scheduler.backoff_max_seconds",           label: "Backoff cap",                      section: "scheduler", kind: "int", unit: "s",   min: 1, max: 86400, restartRequired: true },
    { path: "scheduler.hard_pause_failures",           label: "Hard pause threshold",             section: "scheduler", kind: "int",              min: 1, max: 10000, restartRequired: true },

    // ── Engagement ──────────────────────────────────────────────────
    { path: "engagement.enabled",             label: "Engagement enabled",   section: "engagement", kind: "bool",                            restartRequired: true },
    { path: "engagement.max_daily",           label: "Max daily actions",    section: "engagement", kind: "int",   min: 1, max: 50,          restartRequired: true },
    { path: "engagement.threshold",           label: "Confidence threshold", section: "engagement", kind: "float", min: 0, max: 1,           restartRequired: true },
    { path: "engagement.communication_style", label: "Communication style",  section: "engagement", kind: "string",        max: 500,         restartRequired: true },

    // ── Performance ─────────────────────────────────────────────────
    { path: "performance.llm_concurrency",  label: "LLM concurrency",  section: "performance", kind: "int",  min: 1, max: 10, restartRequired: true },
    { path: "performance.cross_validation", label: "Cross-validation", section: "performance", kind: "bool",                  restartRequired: true },

    // ── Ollama ──────────────────────────────────────────────────────
    { path: "ollama.base_url",         label: "Ollama base URL", section: "ollama", kind: "string",                                       restartRequired: true },
    { path: "ollama.timeout_chat_ms",  label: "Chat timeout",    section: "ollama", kind: "int", unit: "ms", min: 1000, max: 600000,      restartRequired: true },
    { path: "ollama.timeout_embed_ms", label: "Embed timeout",   section: "ollama", kind: "int", unit: "ms", min: 1000, max: 60000,       restartRequired: true },

    // ── Identity ────────────────────────────────────────────────────
    { path: "identity.name", label: "Identity name", section: "identity", kind: "string", restartRequired: true },

    // ── Values Engine — injected into L2/L3 prompts (restart required) ─
    // Case-preserving chip input. Zod caps 10 items @ 200 chars each.
    // Server-side validator also drops items matching FORBIDDEN_PATTERNS
    // (prompt-injection defense) — those rejections surface as warnings
    // on GET /api/v1/values, not as PATCH errors.
    {
        path: "identity.values.epistemic",
        label: "Epistemic",
        description: "How you decide what's true. Injected into L2 + L3 scoring — posts with weak evidence drop, strong evidence lifts.",
        placeholder: "e.g. Evidence from replicated studies over single papers",
        section: "identity", kind: "string[]", maxItemLength: 200, maxItems: 10, lowercase: false, restartRequired: true,
    },
    {
        path: "identity.values.deliberative",
        label: "Deliberative",
        description: "How you reason through tradeoffs. Injected into L3 — nuanced takes score higher than dunks.",
        placeholder: "e.g. Steelman the position I disagree with before rejecting it",
        section: "identity", kind: "string[]", maxItemLength: 200, maxItems: 10, lowercase: false, restartRequired: true,
    },
    {
        path: "identity.values.ethical_boundaries",
        label: "Ethical boundaries",
        description: "Hard lines you refuse to engage with. Injected into L3 as a HARD BLOCK — matching posts are filtered out.",
        placeholder: "e.g. no personal attacks",
        section: "identity", kind: "string[]", maxItemLength: 200, maxItems: 10, lowercase: false, restartRequired: true,
    },
    {
        path: "identity.values.communication",
        label: "Communication",
        description: "Tone for AI-drafted comment replies. Only applies when Comment Engagement is on — does not affect the feed.",
        placeholder: "e.g. measured tone over sharp rhetoric",
        section: "identity", kind: "string[]", maxItemLength: 200, maxItems: 10, lowercase: false, restartRequired: true,
    },

    // ── Filters — hot-reloaded on next pipeline cycle ───────────────
    // runPipeline in src/main.ts re-reads configManager.getFiltersConfig()
    // per invocation, so all filters.* paths are restartRequired: false.
    { path: "filters.layer1.muted_accounts",     label: "Muted accounts",     section: "filters", kind: "string[]", maxItemLength: 255, restartRequired: false },
    { path: "filters.layer1.muted_keywords",     label: "Muted keywords",     section: "filters", kind: "string[]", maxItemLength: 500, restartRequired: false },
    { path: "filters.layer1.allowed_languages",  label: "Allowed languages",  section: "filters", kind: "enum[]",   enumValues: ["cs", "en", "sk", "de", "fr", "es", "pt", "it", "ja"], restartRequired: false },
    { path: "filters.layer1.language_detection", label: "Language detection", section: "filters", kind: "bool",     restartRequired: false },
    { path: "filters.layer3.relevance_threshold", label: "Relevance threshold", section: "filters", kind: "float", min: 0, max: 1, restartRequired: false },

    // ── Scraper media download — changes take effect after restart ───
    // The queue, BytesBudget, and pipeline hooks are captured at startup;
    // runtime edits only surface on the next orchestrator boot.
    {
        path: "scraper.media_download.mode",
        label: "Download mode",
        description: "When to download media. feed_only saves bandwidth; all downloads for every scraped post.",
        section: "scraper", kind: "enum", enumValues: ["none", "feed_only", "all"],
        restartRequired: true,
    },
    {
        path: "scraper.media_download.types",
        label: "Media types",
        description: "Which media types to download. Video is bandwidth-heavy — enable with care.",
        section: "scraper", kind: "enum[]", enumValues: ["image", "gif", "video"],
        restartRequired: true,
    },
    {
        path: "scraper.media_download.max_bytes_per_file",
        label: "Max per file",
        section: "scraper", kind: "int", unit: "bytes",
        min: 1, max: 1024 * 1024 * 1024, // 1 GB hard cap
        restartRequired: true,
    },
    {
        path: "scraper.media_download.max_total_bytes",
        label: "Disk quota",
        description: "Hard ceiling on total media on disk. Seeded from existing files at startup.",
        section: "scraper", kind: "int", unit: "bytes",
        min: 1, max: 1024 * 1024 * 1024 * 1024, // 1 TB
        restartRequired: true,
    },
    {
        path: "scraper.media_download.queue_concurrency",
        label: "Queue concurrency",
        description: "Posts downloading in parallel.",
        section: "scraper", kind: "int", min: 1, max: 16,
        restartRequired: true,
    },
    {
        path: "scraper.media_download.per_post_concurrency",
        label: "Per-post concurrency",
        description: "URLs downloading in parallel within a single post.",
        section: "scraper", kind: "int", min: 1, max: 8,
        restartRequired: true,
    },
    {
        path: "scraper.media_download.retries",
        label: "Retries",
        section: "scraper", kind: "int", min: 0, max: 5,
        restartRequired: true,
    },
];

const PATH_INDEX = new Map<string, AllowlistEntry>(
    DASHBOARD_WRITABLE_PATHS.map((e) => [e.path, e]),
);

export function isWritablePath(p: string): boolean {
    return PATH_INDEX.has(p);
}

export function getAllowlistEntry(p: string): AllowlistEntry | null {
    return PATH_INDEX.get(p) ?? null;
}

export function groupBySection(): Record<AllowlistEntry["section"], AllowlistEntry[]> {
    const out: Record<string, AllowlistEntry[]> = {};
    for (const entry of DASHBOARD_WRITABLE_PATHS) {
        (out[entry.section] ??= []).push(entry);
    }
    return out as Record<AllowlistEntry["section"], AllowlistEntry[]>;
}
