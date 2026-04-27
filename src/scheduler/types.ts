// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 2 — Scheduler Types
 *
 * All types consumed by the Scheduler class.
 * Imports from existing modules for dependency injection.
 *
 * @module scheduler/types
 */

import type { ScraperAdapter, ScraperResult } from "../scraper/index.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { SchedulerConfig } from "../config/schemas.js";

// ============================================================
// Pipeline Result (simplified for Scheduler consumption)
// ============================================================

/**
 * Simplified pipeline result for Scheduler consumption.
 * Maps from Shell 2 CycleResult but exposes only what Scheduler needs.
 */
export interface PipelineCycleResult {
    /** Did the pipeline complete without MODULE-LEVEL errors? */
    success: boolean;

    /** If success=false, which stage failed? */
    failedStage?: string;

    /** Error message if success=false */
    error?: string;

    /** Aggregate stats for audit logging and dashboard */
    stats: {
        totalPosts: number;
        postsShown: number;
        postsFiltered: number;
        processingTimeMs: number;
    };
}

// ============================================================
// Scheduler Dependencies (DI)
// ============================================================

/**
 * Dependencies injected into Scheduler.
 * All are interfaces/abstractions — no concrete implementations imported.
 */
export interface SchedulerDependencies {
    /** Scraper adapter — FileAdapter or StdinAdapter from Module 1 */
    adapter: ScraperAdapter;

    /**
     * Pipeline entry point — Shell 2 Module 8 runCycle function.
     * Scheduler receives it as dependency (decoupled from pipeline internals).
     */
    runPipeline: (posts: NormalizedPost[]) => Promise<PipelineCycleResult>;

    /** Database manager — for scheduler state persistence */
    db: DatabaseManager;

    /** Audit logger — for cycle and scheduler events */
    audit: AuditLogger;

    /** Scheduler config from operator.yaml */
    config: SchedulerConfig;
}

// ============================================================
// Scheduler Status (public state)
// ============================================================

export interface SchedulerStatus {
    /** Current scheduler state */
    state: "idle" | "running" | "paused" | "stopped";

    /** Is a cycle currently executing? */
    currentCycle: boolean;

    /** ISO timestamp of last completed cycle (null if never ran) */
    lastCycleAt: string | null;

    /** Result of last cycle */
    lastCycleResult: "success" | "partial" | "failure" | "empty" | null;

    /** Number of consecutive failures (resets on success) */
    consecutiveFailures: number;

    /** Total cycles completed since first start (persisted across restarts) */
    totalCycles: number;

    /** Estimated ISO timestamp of next scheduled cycle (null if not running) */
    nextCycleAt: string | null;

    /** Interval in minutes */
    intervalMinutes: number;
}

// ============================================================
// Cycle Run Result (internal to scheduler)
// ============================================================

/**
 * Result of a single cycle execution.
 * Combines scrape metadata + pipeline result.
 */
export interface CycleRunResult {
    /** Did the cycle complete? */
    success: boolean;

    /** 'empty' if adapter returned 0 posts, 'error' if exception, 'complete' if pipeline ran */
    outcome: "complete" | "empty" | "error";

    /** Error message if outcome=error */
    error?: string;

    /** Scrape metadata (null if scrape itself failed) */
    scrapeMetadata?: ScraperResult["metadata"];

    /** Pipeline result (null if no posts or scrape failed) */
    pipelineResult?: PipelineCycleResult;

    /** Duration of entire cycle in ms */
    durationMs: number;
}

// ============================================================
// Scheduler Events
// ============================================================

export type SchedulerEvents = {
    "cycle:start": { trigger: "scheduled" | "manual" };
    "cycle:complete": CycleRunResult;
    "cycle:error": { error: Error };
    "scheduler:paused": { reason: string; consecutiveFailures: number };
    "scheduler:resumed": Record<string, never>;
    "scheduler:started": Record<string, never>;
    "scheduler:stopped": Record<string, never>;
};
