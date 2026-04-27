// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for Shell 2 Module 9 — Anomaly Detector
 *
 * Pure function tests — no mocking needed.
 * Pass data in, assert data out.
 */

import { describe, it, expect } from "vitest";
import {
    computeMean,
    computeStdDev,
    checkStatisticalAnomaly,
    detectAnomalies,
    MIN_HISTORY_CYCLES,
    Z_SCORE_THRESHOLD,
    LOW_CONFIDENCE_THRESHOLD_PCT,
    LOW_CONFIDENCE_CUTOFF,
    UNPROCESSED_SPIKE_THRESHOLD,
    RETRY_SPIKE_THRESHOLD,
} from "../../src/pipeline/anomaly_detector.js";
import type { AnomalyInput } from "../../src/pipeline/anomaly_detector.js";

// ═══════════════════════════════════════════════════════════════
// Test data factories
// ═══════════════════════════════════════════════════════════════

function makeInput(overrides: Partial<AnomalyInput> = {}): AnomalyInput {
    return {
        totalPosts: 100,
        finalShown: 15,
        unprocessedCount: 2,
        retryCount: 3,
        l2AvgConfidence: 0.75,
        l3AvgRelevance: 0.45,
        l2LowConfidencePct: 0.1,
        ...overrides,
    };
}

function makeHistory(
    count: number,
    overrides: Partial<AnomalyInput> = {},
): AnomalyInput[] {
    return Array.from({ length: count }, () => makeInput(overrides));
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("Module 9 — Anomaly Detector", () => {
    // ── computeMean ───────────────────────────────────────

    describe("computeMean", () => {
        it("Test 1: basic mean", () => {
            expect(computeMean([10, 20, 30])).toBe(20);
        });

        it("Test 2: empty array → 0", () => {
            expect(computeMean([])).toBe(0);
        });

        it("Test 3: single value", () => {
            expect(computeMean([42])).toBe(42);
        });
    });

    // ── computeStdDev ─────────────────────────────────────

    describe("computeStdDev", () => {
        it("Test 4: known values — population stdDev", () => {
            // Population stdDev of [2, 4, 4, 4, 5, 5, 7, 9] = 2.0
            const values = [2, 4, 4, 4, 5, 5, 7, 9];
            const mean = computeMean(values); // 5.0
            expect(mean).toBe(5);
            expect(computeStdDev(values, mean)).toBe(2);
        });

        it("Test 5: all identical → 0", () => {
            const values = [3, 3, 3, 3, 3];
            const mean = computeMean(values);
            expect(computeStdDev(values, mean)).toBe(0);
        });

        it("Test 6: empty array → 0", () => {
            expect(computeStdDev([], 0)).toBe(0);
        });
    });

    // ── checkStatisticalAnomaly ───────────────────────────

    describe("checkStatisticalAnomaly", () => {
        it("Test 7: above threshold — detects anomaly", () => {
            // history avg ~0.15 with low stdDev, current = 0.8 → massive z-score
            const history = [0.14, 0.15, 0.16, 0.14, 0.15, 0.16, 0.14, 0.15];
            const result = checkStatisticalAnomaly(0.8, history, "above");
            expect(result).not.toBeNull();
            expect(result!.zScore).toBeGreaterThan(Z_SCORE_THRESHOLD);
        });

        it("Test 8: below threshold — detects anomaly", () => {
            const history = [0.14, 0.15, 0.16, 0.14, 0.15, 0.16, 0.14, 0.15];
            const result = checkStatisticalAnomaly(0.01, history, "below");
            expect(result).not.toBeNull();
            expect(result!.zScore).toBeLessThan(-Z_SCORE_THRESHOLD);
        });

        it("Test 9: within range — no anomaly", () => {
            const history = [0.14, 0.15, 0.16, 0.14, 0.15, 0.16, 0.14, 0.15];
            const result = checkStatisticalAnomaly(0.16, history, "above");
            expect(result).toBeNull();
        });

        it("Test 10: stdDev=0 with deviation → anomaly", () => {
            const result = checkStatisticalAnomaly(
                0.16,
                [0.15, 0.15, 0.15, 0.15, 0.15],
                "above",
            );
            expect(result).not.toBeNull();
            expect(result!.zScore).toBe(Infinity);
            expect(result!.stdDev).toBe(0);
        });

        it("Test 11: stdDev=0 with no deviation → no anomaly", () => {
            const result = checkStatisticalAnomaly(
                0.15,
                [0.15, 0.15, 0.15, 0.15, 0.15],
                "above",
            );
            expect(result).toBeNull();
        });

        it('Test 12: exactly at 2σ → NOT anomaly (strict >)', () => {
            // history: [5, 15, 5, 15, 5, 15, 5, 15] → mean=10, stdDev=5
            // 2σ boundary = mean + 2*5 = 20
            // current = exactly 20 → z-score = (20-10)/5 = 2.0 → NOT anomaly
            const history = [5, 15, 5, 15, 5, 15, 5, 15];
            const result = checkStatisticalAnomaly(20, history, "above");
            expect(result).toBeNull();
        });

        it('Test 13: direction "above" ignores below', () => {
            // current far below mean, but direction is "above" → no anomaly
            const history = [0.14, 0.15, 0.16, 0.14, 0.15, 0.16, 0.14, 0.15];
            const result = checkStatisticalAnomaly(0.0, history, "above");
            expect(result).toBeNull();
        });
    });

    // ── detectAnomalies ───────────────────────────────────

    describe("detectAnomalies", () => {
        it("Test 14: normal cycle vs normal history → no anomalies", () => {
            const current = makeInput();
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            expect(anomalies).toEqual([]);
        });

        it("Test 15: shown spike 80% vs avg 15% → HIGH shown_spike", () => {
            const current = makeInput({ finalShown: 80 }); // 80/100 = 80%
            const history = makeHistory(10); // 15/100 = 15%
            const anomalies = detectAnomalies(current, history);
            const spike = anomalies.find((a) => a.type === "shown_spike");
            expect(spike).toBeDefined();
            expect(spike!.severity).toBe("high");
            expect(spike!.currentValue).toBeCloseTo(0.8);
        });

        it("Test 16: shown drop 0% vs avg 15% → MEDIUM shown_drop", () => {
            const current = makeInput({ finalShown: 0 }); // 0%
            const history = makeHistory(10); // 15%
            const anomalies = detectAnomalies(current, history);
            const drop = anomalies.find((a) => a.type === "shown_drop");
            expect(drop).toBeDefined();
            expect(drop!.severity).toBe("medium");
            expect(drop!.currentValue).toBe(0);
        });

        it("Test 17: unprocessed spike 15% → HIGH unprocessed_spike", () => {
            const current = makeInput({ unprocessedCount: 15 }); // 15%
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            const spike = anomalies.find(
                (a) => a.type === "unprocessed_spike",
            );
            expect(spike).toBeDefined();
            expect(spike!.severity).toBe("high");
            expect(spike!.currentValue).toBeCloseTo(0.15);
        });

        it("Test 18: retry spike 25% → HIGH retry_spike", () => {
            const current = makeInput({ retryCount: 25 }); // 25%
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            const spike = anomalies.find((a) => a.type === "retry_spike");
            expect(spike).toBeDefined();
            expect(spike!.severity).toBe("high");
            expect(spike!.currentValue).toBeCloseTo(0.25);
        });

        it("Test 19: relevance inflation 0.9 vs avg ~0.45 → HIGH relevance_inflation", () => {
            const current = makeInput({ l3AvgRelevance: 0.9 });
            const history = makeHistory(10); // l3AvgRelevance = 0.45
            const anomalies = detectAnomalies(current, history);
            const inflation = anomalies.find(
                (a) => a.type === "relevance_inflation",
            );
            expect(inflation).toBeDefined();
            expect(inflation!.severity).toBe("high");
            expect(inflation!.currentValue).toBe(0.9);
        });

        it("Test 20: low confidence > 40% → HIGH low_confidence", () => {
            const current = makeInput({ l2LowConfidencePct: 0.5 }); // 50%
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            const low = anomalies.find((a) => a.type === "low_confidence");
            expect(low).toBeDefined();
            expect(low!.severity).toBe("high");
            expect(low!.currentValue).toBe(0.5);
        });

        it("Test 21: low confidence = null → skip rule", () => {
            const current = makeInput({ l2LowConfidencePct: null });
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            expect(
                anomalies.find((a) => a.type === "low_confidence"),
            ).toBeUndefined();
        });

        it("Test 22: < 5 history cycles → empty array", () => {
            const current = makeInput();
            const history = makeHistory(3);
            const anomalies = detectAnomalies(current, history);
            expect(anomalies).toEqual([]);
        });

        it("Test 23: totalPosts = 0 → empty array", () => {
            const current = makeInput({ totalPosts: 0 });
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            expect(anomalies).toEqual([]);
        });

        it("Test 24: multiple anomalies simultaneously → returns all", () => {
            const current = makeInput({
                finalShown: 80, // 80% shown (spike)
                retryCount: 25, // 25% retry (spike)
                l2LowConfidencePct: 0.5, // 50% low confidence
            });
            const history = makeHistory(10); // normal
            const anomalies = detectAnomalies(current, history);
            expect(anomalies.length).toBeGreaterThanOrEqual(3);
            const types = anomalies.map((a) => a.type);
            expect(types).toContain("shown_spike");
            expect(types).toContain("retry_spike");
            expect(types).toContain("low_confidence");
        });

        it("Test 25: boundary — unprocessed exactly 10% → NOT anomaly", () => {
            const current = makeInput({ unprocessedCount: 10 }); // 10/100 = exactly 10%
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            expect(
                anomalies.find((a) => a.type === "unprocessed_spike"),
            ).toBeUndefined();
        });

        it("Test 26: boundary — retry exactly 20% → NOT anomaly", () => {
            const current = makeInput({ retryCount: 20 }); // 20/100 = exactly 20%
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            expect(
                anomalies.find((a) => a.type === "retry_spike"),
            ).toBeUndefined();
        });

        it("Test 27: history with totalPosts=0 filtered out for statistical rules", () => {
            // History includes empty cycles — they should be filtered before stat computation
            const history = [
                ...makeHistory(8),
                makeInput({ totalPosts: 0, finalShown: 0 }),
                makeInput({ totalPosts: 0, finalShown: 0 }),
            ];
            // Current is normal — should produce no anomalies
            const current = makeInput();
            const anomalies = detectAnomalies(current, history);
            // No crash, and no false anomalies from the 0-totalPosts entries
            expect(
                anomalies.find((a) => a.type === "shown_spike"),
            ).toBeUndefined();
            expect(
                anomalies.find((a) => a.type === "shown_drop"),
            ).toBeUndefined();
        });

        it("Test 28: anomaly message is human-readable string", () => {
            const current = makeInput({ finalShown: 80 }); // spike
            const history = makeHistory(10);
            const anomalies = detectAnomalies(current, history);
            const spike = anomalies.find((a) => a.type === "shown_spike");
            expect(spike).toBeDefined();
            expect(spike!.message).toContain("%");
            expect(spike!.message).toContain("mean");
            expect(typeof spike!.message).toBe("string");
            expect(spike!.message.length).toBeGreaterThan(20);
        });
    });

    // ── Constants verification ────────────────────────────

    describe("Constants", () => {
        it("MIN_HISTORY_CYCLES = 5", () => {
            expect(MIN_HISTORY_CYCLES).toBe(5);
        });

        it("Z_SCORE_THRESHOLD = 2", () => {
            expect(Z_SCORE_THRESHOLD).toBe(2);
        });

        it("threshold constants exportable", () => {
            expect(LOW_CONFIDENCE_THRESHOLD_PCT).toBe(0.4);
            expect(LOW_CONFIDENCE_CUTOFF).toBe(0.5);
            expect(UNPROCESSED_SPIKE_THRESHOLD).toBe(0.1);
            expect(RETRY_SPIKE_THRESHOLD).toBe(0.2);
        });
    });
});
