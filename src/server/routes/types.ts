// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 4+5 — Route Types
 * @module server/routes/types
 */

import type { DatabaseManager } from "../../storage/database.js";
import type { AuditLogger } from "../../storage/audit_logger.js";
import type { Scheduler } from "../../scheduler/index.js";
import type { ScraperAdapter } from "../../scraper/index.js";
import type { CredentialManager } from "../../credentials/manager.js";
import type { QueueManager } from "../../engagement/queue_manager.js";
import type { DeviceRepo } from "../auth/device_repo.js";
import type { PairingWindow } from "../pairing_window.js";
import type { MobileConfig } from "../../config/schemas.js";
import type { ConfigManager } from "../../config/manager.js";
import type { OllamaClient } from "../../llm/ollama_client.js";
import type { ValuesEngine } from "../../values/engine.js";

/** Shell 15: dependencies needed by mobile routers. Omitted when mobile.enabled=false. */
export interface MobileRouteDependencies {
    deviceRepo: DeviceRepo;
    pairingWindow: PairingWindow;
    config: MobileConfig;
}

export interface RouteDependencies {
    db: DatabaseManager;
    audit: AuditLogger;
    scheduler?: Scheduler;
    adapter?: ScraperAdapter;
    ollamaHealthCheck?: () => Promise<{ ok: boolean; version?: string; models?: string[] }>;
    credentialManager?: CredentialManager;
    queueManager?: QueueManager;
    /** Shell 15: present only when mobile bridge is enabled. */
    mobile?: MobileRouteDependencies;
    /** Shell 16: required for dashboard config editor. */
    configManager?: ConfigManager;
    /** Shell 16: Ollama client for dry-run filter previews. Optional — without
     *  it, /api/v1/filters/dry-run returns 503. */
    ollama?: OllamaClient;
    /** Shell 16: values engine for injecting L2/L3 prompt fragments into
     *  dry-run requests so previews match live-cycle prompts. */
    valuesEngine?: ValuesEngine;
    /** HMAC key for signing media URLs emitted by the feed route. Optional —
     *  without it, feed responses omit `local_url`/`local_poster_url` and
     *  clients fall back to the remote URL. */
    apiToken?: string;
}


/** Feed post — mapped from DB join for API response */
export interface FeedPost {
    id: string;
    platform: string;
    author: {
        handle: string;
        displayName: string;
    };
    content: string; // truncated to 500 chars for list view
    contentLang: string | null;
    /** Raw `media_json` column, enriched at serialization time with signed
     *  `local_url` / `local_poster_url` fields for entries that have been
     *  downloaded locally. Still a JSON string — dashboard parses client-side. */
    mediaJson: string | null;
    rawUrl: string;
    createdAt: string;
    scrapedAt: string;
    l2Category: string | null;
    l2Confidence: number | null;
    l3Relevance: number | null;
    l3Summary: string | null;
    finalStatus: string;
    feedback: {
        action: string;
        note: string | null;
    } | null;
}

/** Post detail — full content, all filter results */
export interface PostDetail extends Omit<FeedPost, "content"> {
    content: string; // full content, not truncated
    l1Passed: boolean;
    l1Reason: string | null;
    l2Sentiment: number | null;
    l3Reason: string | null;
    metricsLikes: number | null;
    metricsReposts: number | null;
    metricsReplies: number | null;
}

/** Paginated response wrapper */
export interface PaginatedResponse<T> {
    data: T[];
    pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    };
}
