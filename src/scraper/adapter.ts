// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — Scraper Adapter Interface
 *
 * Abstract adapter for data ingestion. Pipeline doesn't know where data
 * comes from — only that it gets NormalizedPost[].
 *
 * Used by: Shell 3 Module 2 (Scheduler)
 * Implements: Architecture v0.4.1 §2.6, Implementation Plan §A4
 *
 * AUDIT_TODO #7: When real scraper/manager is implemented, add on spawn:
 *   audit.log("system", "scraper_start", platform, {
 *       platform: string, adapter: string, trigger: "scheduled" | "manual",
 *   });
 *
 * AUDIT_TODO #8: When real scraper/manager is implemented, add on exit:
 *   audit.log("system", "scraper_done" | "scraper_crash" | "scraper_timeout", platform, {
 *       platform: string, duration_ms: number, posts_scraped?: number,
 *       exit_code?: number, error?: string,
 *   });
 *
 * @module scraper/adapter
 */

import type { NormalizedPost } from "../schemas/normalized_post.js";

// ============================================================
// TYPES
// ============================================================

export interface ScraperResult {
    /** Validated posts ready for pipeline processing. */
    posts: NormalizedPost[];

    metadata: {
        /**
         * Source identifier.
         * Format: "file:<relative_path>" | "stdin"
         */
        source: string;

        /** ISO 8601 timestamp of when scrape() was called. */
        scrapedAt: string;

        /** Total lines/entries read from source BEFORE validation. */
        rawCount: number;

        /** Lines/entries that failed NormalizedPost validation. */
        invalidCount: number;

        /** Lines/entries that passed validation (= posts.length). */
        validCount: number;
    };
}

export interface HealthCheckResult {
    ok: boolean;
    message: string;
}

// ============================================================
// INTERFACE
// ============================================================

/**
 * Abstract adapter for data ingestion.
 * Pipeline doesn't know where data comes from — only that it gets NormalizedPost[].
 *
 * Contract:
 * - scrape() returns validated NormalizedPost[] (invalid entries skipped, not thrown)
 * - scrape() returns empty array if no data available (NOT an error)
 * - scrape() throws only on infrastructure failure (disk error, permission denied)
 * - healthCheck() NEVER throws — always returns { ok, message }
 */
export interface ScraperAdapter {
    /** Human-readable adapter name. Used in audit logs and system status. */
    readonly name: string;

    /**
     * Fetch posts from the data source. Optional `signal` cancels in-flight
     * work (e.g. on cycle timeout). Implementations that spawn external
     * processes (docker) MUST actively terminate them on abort to avoid
     * ghost work overlapping the next cycle.
     */
    scrape(options?: { signal?: AbortSignal }): Promise<ScraperResult>;

    /** Check if adapter is ready to operate. Never throws. */
    healthCheck(): Promise<HealthCheckResult>;
}

// ============================================================
// Shell 14: Docker session types
// ============================================================

/** Result of a Docker scraper session (Shell 14). */
export interface DockerSessionResult {
    status: 'completed' | 'crashed' | 'timeout' | 'credential_error';
    postsReceived: number;
    credentialExpired: boolean;
    error?: string;
}

/** Response shape for GET /api/v1/scraper/status (Shell 14). */
export interface ScraperStatusInfo {
    adapter: 'docker' | 'file' | 'stdin';
    dockerAvailable: boolean;
    imageFound: boolean;
    sessionStatus: 'idle' | 'running' | 'error';
    lastSessionResult?: DockerSessionResult;
}
