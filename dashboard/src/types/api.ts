// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3+10 Dashboard — API Types
 *
 * All types matching backend response shapes.
 */

// ═══════════════════════════════════════════════════════════════
// Generic API response wrapper
// ═══════════════════════════════════════════════════════════════

export interface ApiResponse<T> {
    ok: boolean;
    data: T;
    error?: string;
}

export interface PaginatedResponse<T> {
    ok: boolean;
    data: T[];
    pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
        // Shell 10 pagination
        per_page?: number;
        total_pages?: number;
    };
}

// ═══════════════════════════════════════════════════════════════
// Feed (Module 4 backend)
// ═══════════════════════════════════════════════════════════════

/**
 * Single media entry parsed from `mediaJson`. Mirrors `MediaSchema` on the
 * server side. `local_url` / `local_poster_url` are pre-signed URLs emitted
 * by the feed route when the downloader has saved the file locally —
 * preferred over `url` / `poster_url` because they hit our cache, not the
 * remote CDN.
 */
export interface PostMedia {
    type: 'image' | 'gif' | 'video' | 'link';
    url: string;
    poster_url?: string;
    local_path?: string;
    local_poster_path?: string;
    local_url?: string;
    local_poster_url?: string;
}

export interface FeedPost {
    id: string;
    platform: string;
    author: {
        handle: string;
        displayName: string;
    };
    content: string;
    contentLang: string | null;
    mediaJson: string | null;
    rawUrl: string;
    createdAt: string;
    scrapedAt: string;
    l2Category: string | null;
    l2Confidence: number | null;
    l3Relevance: number | null;
    l3Summary: string | null;
    finalStatus: string;
    feedback: { action: string; note: string | null } | null;
    disagreementFlag?: boolean;
    hasDissentingView?: boolean;
}

export interface PostDetail extends FeedPost {
    l1Passed?: boolean;
    l1Reason?: string | null;
    l2Sentiment?: string | null;
    l3Reason?: string | null;
    metricsLikes?: number | null;
    metricsReposts?: number | null;
    metricsReplies?: number | null;
    crossValidation?: CrossValidationData | null;
    dissentingView?: DissentingViewData | null;
}

/** Shell 9: Cross-validation data for post detail */
export interface CrossValidationData {
    performed: boolean;
    primaryModel: string;
    primaryScore: number;
    validatorModel: string;
    validatorScore: number;
    agreement: boolean;
    delta: number;
}

/** Shell 9: Dissenting view data for post detail */
export interface DissentingViewData {
    triggerReason: string;
    model: string;
    checks: ChecklistItem[] | null;
    applicableCount: number;
    hasAlternative: boolean;
    alternativeInterpretation: string | null;
    confidence: number | null;
}

/** Shell 9: Single checklist item */
export interface ChecklistItem {
    id: string;
    name: string;
    applicable: boolean;
    finding: string | null;
}

export interface FeedbackRequest {
    action: 'approve' | 'reject';
    note?: string;
}

// ═══════════════════════════════════════════════════════════════
// Quarantine (Shell 10 — quarantine_log based)
// ═══════════════════════════════════════════════════════════════

export interface QuarantinePost {
    id: number;
    post_id: string;
    platform: string;
    author: {
        handle: string;
        displayName: string;
    };
    content: string;
    contentLang: string | null;
    rawUrl: string;
    postCreatedAt: string;
    scrapedAt: string;
    filterLevel: 'L1' | 'L2' | 'L3';
    rejectionReason: string;
    rejectionDetail: string | null;
    l2Relevance: number | null;
    l2Category: string | null;
    l3Relevance: number | null;
    l3Summary: string | null;
    valuesApplied: string | null;
    rescued: boolean;
    rescuedAt: string | null;
    createdAt: string;
}

export interface QuarantineStats {
    total: number;
    by_level: Record<string, number>;
    by_reason: Record<string, number>;
    rescued_count: number;
}

export interface QuarantineResponse {
    data: QuarantinePost[];
    pagination: {
        page: number;
        per_page: number;
        total: number;
        total_pages: number;
    };
    stats: QuarantineStats;
}

// ═══════════════════════════════════════════════════════════════
// System Status (Module 5 backend)
// ═══════════════════════════════════════════════════════════════

export interface SystemStatus {
    ollama: { ok: boolean; version?: string; models?: string[] };
    database: { ok: boolean; postCount: number; feedbackCount: number; cycleCount: number };
    scheduler: { state: string; currentCycle: boolean; lastCycleAt: string | null };
    scraper: { ok: boolean; adapter: string; message?: string };
    pipeline: { configured: boolean };
}

export interface CycleHistoryEntry {
    cycleId: string;
    totalScraped: number;
    passedL1: number;
    passedL2: number;
    passedL3: number;
    finalShown: number;
    l2AvgConfidence: number | null;
    l3AvgRelevance: number | null;
    processingTimeMs: number;
    createdAt: string;
}

export interface AnomalyEntry {
    id: number;
    actor: string;
    action: string;
    target: string | null;
    metadata: Record<string, unknown> | null;
    created_at: string;
}

// ═══════════════════════════════════════════════════════════════
// Scheduler (Module 5 backend)
// ═══════════════════════════════════════════════════════════════

export interface SchedulerStatus {
    state: 'idle' | 'running' | 'paused' | 'stopped' | 'waiting_for_setup';
    health: 'healthy' | 'degraded' | 'backoff';
    currentCycle: boolean;
    lastCycleAt: string | null;
    lastCycleResult: 'success' | 'partial' | 'failure' | 'empty' | null;
    consecutiveFailures: number;
    totalCycles: number;
    nextCycleAt: string | null;
    nextCycleDelayMs: number | null;
    intervalMinutes: number;
    cycleTimeoutMinutes: number;
    connectedPlatforms: readonly string[];
}

// ═══════════════════════════════════════════════════════════════
// Audit Log (Module 5 backend)
// ═══════════════════════════════════════════════════════════════

export interface AuditEntry {
    id: number;
    actor: string;
    action: string;
    target: string | null;
    metadata: unknown;
    createdAt: string;
}

export interface AuditResponse {
    entries: AuditEntry[];
    total: number;
    limit: number;
    offset: number;
}

/** Values engine status (Shell 8) */
export type ValuesCategory = 'epistemic' | 'deliberative' | 'ethical_boundaries' | 'communication';

export interface ValuesStatus {
    active: boolean;
    categories: ValuesCategory[];
    /** Counts reflect VALIDATED values (post prompt-injection filter), not raw YAML. */
    counts: Record<ValuesCategory, number>;
    /** Validated (sanitized) value strings, rendered read-only in the widget. */
    values: Record<ValuesCategory, string[]>;
    /** Silent-rejection notices. Empty when all configured values were accepted. */
    warnings: string[];
    /**
     * v1 is always null (cache is write-once at startup).
     * If a future reload path populates this, render as a red error block above warnings.
     */
    lastError: string | null;
}

// ═══════════════════════════════════════════════════════════════
// Credentials (Shell 12)
// ═══════════════════════════════════════════════════════════════

/** Credential summary — NEVER contains value field (SI-23) */
export interface CredentialSummary {
    id: string;
    type: string;
    status: 'active' | 'expired' | 'not_configured';
    associated_handle?: string;
    last_used?: string;
    created_at: string;
}

export type TwitterReauthStatus =
    | { state: 'idle' }
    | { state: 'starting'; startedAt: number }
    | { state: 'ready'; startedAt: number; readyAt: number; noVncPort: number }
    | {
        state: 'completed';
        startedAt: number;
        completedAt: number;
        handle?: string;
    }
    | {
        state: 'failed';
        startedAt: number;
        failedAt: number;
        error: string;
    };

// ═══════════════════════════════════════════════════════════════
// Outbound Queue (Shell 13)
// ═══════════════════════════════════════════════════════════════

export interface OutboundQueueEntry {
    id: number;
    platform: string;
    target_post_id: string;
    target_comment_id: string | null;
    proposed_text: string;
    final_text: string | null;
    status: 'pending' | 'approved' | 'sent' | 'failed' | 'discarded';
    confidence: number | null;
    viewpoint_topic: string | null;
    filter_report: string | null;
    operator_approved_at: string | null;
    sent_at: string | null;
    error_message: string | null;
    created_at: string;
}

export interface OutboundStatus {
    enabled: boolean;
    daily_count: number;
    daily_limit: number;
    kill_switch_active: boolean;
}

export interface ApproveResult {
    success: boolean;
    comment_id?: string;
    error?: string;
}

export interface EditResult {
    success: boolean;
    boundary_blocked: boolean;
    updated_text: string;
    filter_report: unknown;
}
