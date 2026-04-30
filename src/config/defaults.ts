// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import type { OperatorConfig, FiltersConfig, PlatformsConfig } from "./schemas.js";

export const DEFAULT_OPERATOR_CONFIG: OperatorConfig = {
    security: {
        network_mode: "local_only",
        allowed_endpoints: [],
    },
    models: {
        l2: "llama3.2:3b",
        l3: "llama3.1:8b",
        l3_validator: null,
        embedding: "nomic-embed-text",
    },
    dashboard: {
        bind_address: "127.0.0.1",
        port: 3847,
    },
    // Shell 2 extensions
    storage: {
        db_path: "data/openalter.db",
    },
    performance: {
        llm_concurrency: 1,
        cross_validation: false,
    },
    ollama: {
        base_url: "http://127.0.0.1:11434",
        timeout_chat_ms: 180000,
        timeout_embed_ms: 10000,
    },
    // Shell 3 extensions
    server: {
        port: 3000,
        host: "127.0.0.1",
        api_token: "",
        cors_origins: [],
    },
    scheduler: {
        enabled: true,
        interval_minutes: 0,
        min_cycle_interval_seconds: 60,
        cycle_timeout_minutes: 60,
        max_consecutive_failures: 3,
        backoff_base_seconds: 30,
        backoff_max_seconds: 1800,
        hard_pause_failures: 50,
        adapter: "docker",
    },
    scraper: {
        file_adapter: {
            incoming_dir: "data/incoming",
            processed_dir: "data/processed",
            watch: false,
        },
        media_download: {
            mode: "feed_only",
            types: ["image", "gif"],
            max_bytes_per_file: 25 * 1024 * 1024,
            max_total_bytes: 10 * 1024 * 1024 * 1024,
            max_queue_size: 1000,
            queue_concurrency: 4,
            per_post_concurrency: 1,
            retries: 2,
            storage_dir: "data/media",
        },
    },
    // Shell 8 extensions (Values Engine)
    identity: {
        self_description: "",
        values: {
            epistemic: [],
            deliberative: [],
            ethical_boundaries: [],
            communication: [],
        },
    },
    // Shell 13 extensions (Comment Engagement Pipeline)
    engagement: {
        enabled: false,
        max_daily: 10,
        threshold: 0.8,
        communication_style: "",
    },
    // Shell 14 extensions (Docker Scraper Adapter)
    docker: {
        scraper_image: "openalter-scraper:latest",
        scraper_network: "openalter-scraper-net",
        container_name_prefix: "openalter-scraper",
        session_timeout_ms: 300000,
    },
    // Shell 15 extensions (Mobile API Bridge)
    mobile: {
        enabled: false,
        tailscale_interface_ip: "",
        port: 3847,
        bcrypt_rounds: 12,
        token_cache_ttl_sec: 60,
        default_token_ttl_days: 90,
        rate_limit: {
            bucket_capacity: 60,
            refill_per_min: 40,
        },
        pair_window_minutes: 5,
        rotation_overlap_days: 7,
    },
    // Onboarding wizard
    onboarding: {
        completed_at: null,
        archetype_ids: [],
        archetype_id: null,
        path: null,
    },
};

export const DEFAULT_FILTERS_CONFIG: FiltersConfig = {
    layer1: {
        muted_accounts: [],
        muted_keywords: [],
        dedup_window_hours: 48,
        // Shell 2 extensions
        dedup_threshold: 0.95,
        dedup_window_days: 7,
        language_detection: true,
        allowed_languages: ["cs", "en", "sk"],
    },
    layer2: {
        categories: {
            filter_out: [],
            pass_through: [],
        },
        model: "llama3.2:3b",
        threshold: 0.5,
        // Shell 2 extensions
        truncate_limit: 2000,
        max_output_tokens: 256,
    },
    layer3: {
        interests: {},
        relevance_threshold: 0.3,
        model: "llama3.1:8b",
        rag_top_k: 5,
        rag_token_budget: 800,
        // Shell 2 extensions
        truncate_limit: 8000,
        max_output_tokens: 512,
        // Shell 9 extensions
        disagreement_threshold: 0.3,
    },
};

export const DEFAULT_PLATFORMS_CONFIG: PlatformsConfig = {};
