// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 9 — Anomaly Detector
 *
 * Statistical anomaly detection for pipeline cycle metrics.
 * PURE FUNCTION module — no DB, no network, no side effects.
 *
 * Implements:
 * - specs/shell2-scope-module9-anomaly-detector.md
 * - TB-20: Read-only — no writes, no side effects
 * - TB-21: Anomaly messages contain only numeric metrics, never raw post content
 *
 * @module pipeline
 */

// ═══════════════════════════════════════════════════════════════
// Constants (all exported for testing)
// ═══════════════════════════════════════════════════════════════

/** Minimum number of historical cycles for meaningful statistics */
export const MIN_HISTORY_CYCLES = 5;

/** Z-score threshold for statistical anomalies */
export const Z_SCORE_THRESHOLD = 2;

/** Absolute threshold: % of posts with L2 confidence < 0.5 */
export const LOW_CONFIDENCE_THRESHOLD_PCT = 0.4;

/** L2 confidence below this cutoff counts as "low" */
export const LOW_CONFIDENCE_CUTOFF = 0.5;

/** Absolute threshold: unprocessed / total > 10% */
export const UNPROCESSED_SPIKE_THRESHOLD = 0.1;

/** Absolute threshold: retry_count / total > 20% */
export const RETRY_SPIKE_THRESHOLD = 0.2;

/** Absolute threshold: poison_pill_count / total > 5% (posts permanently dropped after N failed LLM attempts) */
export const POISON_PILL_SPIKE_THRESHOLD = 0.05;

// ═══════════════════════════════════════════════════════════════
// TypeScript Types (all exported)
// ═══════════════════════════════════════════════════════════════

/**
 * Focused input type for anomaly detection.
 * Contains ONLY the fields needed for the 6 detection rules.
 * NOT the full CycleMetrics DB row.
 *
 * Module 8 (runCycle) is responsible for transforming
 * CycleStats/CycleMetrics → AnomalyInput.
 */
export interface AnomalyInput {
    /** Total number of scraped posts in cycle */
    totalPosts: number;
    /** Number of posts shown on dashboard (L3 relevance >= threshold) */
    finalShown: number;
    /** Number of unprocessed/failed posts */
    unprocessedCount: number;
    /** Number of retries in cycle */
    retryCount: number;
    /** Average L2 confidence (null if no posts categorized) */
    l2AvgConfidence: number | null;
    /** Average L3 relevance (null if no posts scored) */
    l3AvgRelevance: number | null;
    /** Percentage of posts with L2 confidence < 0.5 (0.0–1.0, null if unknown) */
    l2LowConfidencePct: number | null;
    /** Posts permanently dropped this cycle after exhausting retry budget (poison pills) */
    poisonPillCount: number;
}

/** Anomaly type — string literal union for the 6 detection rules */
export type AnomalyType =
    | "shown_spike"          // Rule 1: too many shown
    | "shown_drop"           // Rule 2: too few shown
    | "low_confidence"       // Rule 3: low L2 confidence (absolute)
    | "unprocessed_spike"    // Rule 4: unprocessed spike (absolute)
    | "retry_spike"          // Rule 5: retry spike (absolute)
    | "relevance_inflation"  // Rule 6: L3 relevance inflation
    | "poison_pill_spike";   // Rule 7: poison-pill drops (absolute) — indicates a systematic LLM problem

/** Anomaly severity */
export type AnomalySeverity = "medium" | "high";

/** Detected anomaly */
export interface Anomaly {
    /** Anomaly type */
    type: AnomalyType;
    /** Severity */
    severity: AnomalySeverity;
    /** Current metric value */
    currentValue: number;
    /** Historical mean (NaN for absolute rules) */
    historicalMean: number;
    /** Historical standard deviation (NaN for absolute rules) */
    historicalStdDev: number;
    /** Human-readable message for dashboard/audit log */
    message: string;
}

/** Statistical check result — exported for testing */
export interface StatResult {
    /** Mean of historical values */
    mean: number;
    /** Standard deviation */
    stdDev: number;
    /** Z-score of current value */
    zScore: number;
}

// ═══════════════════════════════════════════════════════════════
// Statistical Helpers (all exported for testing)
// ═══════════════════════════════════════════════════════════════

/**
 * Arithmetic mean of an array of numbers.
 * Returns 0 for empty array.
 */
export function computeMean(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Population standard deviation (divide by N, NOT N-1).
 * Returns 0 for empty array.
 *
 * @param values - Array of numbers
 * @param mean - Pre-computed mean (from computeMean)
 */
export function computeStdDev(values: number[], mean: number): number {
    if (values.length === 0) return 0;
    const squaredDiffs = values.map((v) => (v - mean) ** 2);
    return Math.sqrt(
        squaredDiffs.reduce((sum, d) => sum + d, 0) / values.length,
    );
}

/**
 * Check for statistical anomaly using mean ± 2σ.
 *
 * Special case: if stdDev === 0 (all historical values identical),
 * ANY deviation from mean is an anomaly.
 *
 * @param current - Current cycle value
 * @param history - Historical values
 * @param direction - "above" (> mean + 2σ), "below" (< mean - 2σ), "both"
 * @returns StatResult if anomaly detected, null otherwise
 */
export function checkStatisticalAnomaly(
    current: number,
    history: number[],
    direction: "above" | "below" | "both",
): StatResult | null {
    if (history.length === 0) return null;

    const mean = computeMean(history);
    const stdDev = computeStdDev(history, mean);

    // Special case: stdDev === 0 → all historical values identical
    // Any deviation from mean is an anomaly
    if (stdDev === 0) {
        if (current !== mean) {
            const zScore = current > mean ? Infinity : -Infinity;
            const isAnomaly =
                direction === "above"
                    ? current > mean
                    : direction === "below"
                        ? current < mean
                        : true; // "both" — any deviation
            return isAnomaly ? { mean, stdDev, zScore } : null;
        }
        return null; // current === mean, no deviation
    }

    const zScore = (current - mean) / stdDev;

    // Strict comparison: > 2, NOT >= 2 (exactly at boundary is NOT anomaly)
    const isAnomaly =
        direction === "above"
            ? zScore > Z_SCORE_THRESHOLD
            : direction === "below"
                ? zScore < -Z_SCORE_THRESHOLD
                : Math.abs(zScore) > Z_SCORE_THRESHOLD;

    return isAnomaly ? { mean, stdDev, zScore } : null;
}

// ═══════════════════════════════════════════════════════════════
// Rule Functions (private — not exported)
// ═══════════════════════════════════════════════════════════════

/** Rule 1: Shown spike — too many posts shown (statistical, HIGH) */
function checkShownSpike(
    current: AnomalyInput,
    history: AnomalyInput[],
): Anomaly | null {
    const currentPct = current.finalShown / current.totalPosts;
    const historyPcts = history
        .filter((h) => h.totalPosts > 0)
        .map((h) => h.finalShown / h.totalPosts);

    const stat = checkStatisticalAnomaly(currentPct, historyPcts, "above");
    if (!stat) return null;

    return {
        type: "shown_spike",
        severity: "high",
        currentValue: currentPct,
        historicalMean: stat.mean,
        historicalStdDev: stat.stdDev,
        message: `Shown rate ${(currentPct * 100).toFixed(1)}% exceeds historical mean ${(stat.mean * 100).toFixed(1)}% + 2σ (z=${stat.zScore.toFixed(2)})`,
    };
}

/** Rule 2: Shown drop — too few posts shown (statistical, MEDIUM) */
function checkShownDrop(
    current: AnomalyInput,
    history: AnomalyInput[],
): Anomaly | null {
    const currentPct = current.finalShown / current.totalPosts;
    const historyPcts = history
        .filter((h) => h.totalPosts > 0)
        .map((h) => h.finalShown / h.totalPosts);

    const stat = checkStatisticalAnomaly(currentPct, historyPcts, "below");
    if (!stat) return null;

    return {
        type: "shown_drop",
        severity: "medium",
        currentValue: currentPct,
        historicalMean: stat.mean,
        historicalStdDev: stat.stdDev,
        message: `Shown rate ${(currentPct * 100).toFixed(1)}% below historical mean ${(stat.mean * 100).toFixed(1)}% - 2σ (z=${stat.zScore.toFixed(2)})`,
    };
}

/** Rule 3: Low L2 confidence — ABSOLUTE threshold (HIGH) */
function checkLowConfidence(current: AnomalyInput): Anomaly | null {
    if (current.l2LowConfidencePct === null) return null;
    if (current.l2LowConfidencePct <= LOW_CONFIDENCE_THRESHOLD_PCT) return null;

    return {
        type: "low_confidence",
        severity: "high",
        currentValue: current.l2LowConfidencePct,
        historicalMean: NaN, // absolute rule — no historical data
        historicalStdDev: NaN,
        message: `${(current.l2LowConfidencePct * 100).toFixed(1)}% of posts have L2 confidence < ${LOW_CONFIDENCE_CUTOFF} (threshold: ${(LOW_CONFIDENCE_THRESHOLD_PCT * 100).toFixed(0)}%)`,
    };
}

/** Rule 4: Unprocessed spike — ABSOLUTE threshold (HIGH) */
function checkUnprocessedSpike(current: AnomalyInput): Anomaly | null {
    const pct = current.unprocessedCount / current.totalPosts;
    if (pct <= UNPROCESSED_SPIKE_THRESHOLD) return null;

    return {
        type: "unprocessed_spike",
        severity: "high",
        currentValue: pct,
        historicalMean: NaN,
        historicalStdDev: NaN,
        message: `Unprocessed rate ${(pct * 100).toFixed(1)}% exceeds threshold ${(UNPROCESSED_SPIKE_THRESHOLD * 100).toFixed(0)}%`,
    };
}

/** Rule 5: Retry spike — ABSOLUTE threshold (HIGH) */
function checkRetrySpike(current: AnomalyInput): Anomaly | null {
    const pct = current.retryCount / current.totalPosts;
    if (pct <= RETRY_SPIKE_THRESHOLD) return null;

    return {
        type: "retry_spike",
        severity: "high",
        currentValue: pct,
        historicalMean: NaN,
        historicalStdDev: NaN,
        message: `Retry rate ${(pct * 100).toFixed(1)}% exceeds threshold ${(RETRY_SPIKE_THRESHOLD * 100).toFixed(0)}%`,
    };
}

/** Rule 7: Poison-pill spike — ABSOLUTE threshold (HIGH) */
function checkPoisonPillSpike(current: AnomalyInput): Anomaly | null {
    if (!Number.isFinite(current.poisonPillCount)) return null;
    const pct = current.poisonPillCount / current.totalPosts;
    if (pct <= POISON_PILL_SPIKE_THRESHOLD) return null;

    return {
        type: "poison_pill_spike",
        severity: "high",
        currentValue: pct,
        historicalMean: NaN,
        historicalStdDev: NaN,
        message: `Poison-pill drops ${(pct * 100).toFixed(1)}% exceed threshold ${(POISON_PILL_SPIKE_THRESHOLD * 100).toFixed(0)}% — LLM output is systematically invalid`,
    };
}

/** Rule 6: Relevance inflation — L3 avg relevance (statistical, HIGH) */
function checkRelevanceInflation(
    current: AnomalyInput,
    history: AnomalyInput[],
): Anomaly | null {
    if (current.l3AvgRelevance === null) return null;
    const historyValues = history
        .filter((h) => h.l3AvgRelevance !== null)
        .map((h) => h.l3AvgRelevance as number);

    if (historyValues.length < MIN_HISTORY_CYCLES) return null;

    const stat = checkStatisticalAnomaly(
        current.l3AvgRelevance,
        historyValues,
        "above",
    );
    if (!stat) return null;

    return {
        type: "relevance_inflation",
        severity: "high",
        currentValue: current.l3AvgRelevance,
        historicalMean: stat.mean,
        historicalStdDev: stat.stdDev,
        message: `L3 avg relevance ${current.l3AvgRelevance.toFixed(3)} exceeds historical mean ${stat.mean.toFixed(3)} + 2σ (z=${stat.zScore.toFixed(2)})`,
    };
}

// ═══════════════════════════════════════════════════════════════
// Main API (exported)
// ═══════════════════════════════════════════════════════════════

/**
 * Detect anomalies by comparing current cycle metrics to history.
 *
 * PURE FUNCTION — no side effects.
 * Returns empty array if:
 * - history.length < MIN_HISTORY_CYCLES (5)
 * - current.totalPosts === 0
 *
 * @param current - Metrics of just-completed cycle
 * @param history - Historical metrics (last N cycles, EXCLUDING current)
 * @returns Array of detected anomalies (may be empty)
 */
export function detectAnomalies(
    current: AnomalyInput,
    history: AnomalyInput[],
): Anomaly[] {
    // Early exit: insufficient history
    if (history.length < MIN_HISTORY_CYCLES) return [];
    // Early exit: empty cycle (division by zero protection)
    if (current.totalPosts === 0) return [];

    const anomalies: Anomaly[] = [];

    // Statistical rules (need history)
    const rule1 = checkShownSpike(current, history);
    if (rule1) anomalies.push(rule1);

    const rule2 = checkShownDrop(current, history);
    if (rule2) anomalies.push(rule2);

    const rule6 = checkRelevanceInflation(current, history);
    if (rule6) anomalies.push(rule6);

    // Absolute rules (fixed thresholds, no history needed)
    const rule3 = checkLowConfidence(current);
    if (rule3) anomalies.push(rule3);

    const rule4 = checkUnprocessedSpike(current);
    if (rule4) anomalies.push(rule4);

    const rule5 = checkRetrySpike(current);
    if (rule5) anomalies.push(rule5);

    const rule7 = checkPoisonPillSpike(current);
    if (rule7) anomalies.push(rule7);

    return anomalies;
}
