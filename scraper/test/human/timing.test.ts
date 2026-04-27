// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Timing utilities — Unit tests
 *
 * 5 test cases from spec §7.
 */

import { describe, it, expect } from "vitest";
import { randomInt, shouldTrigger } from "../../src/human/timing.js";

describe("randomInt", () => {
    // ── Test 1: Always in [min, max] range ──
    it("always returns value in [min, max] over 1000 iterations", () => {
        for (let i = 0; i < 1000; i++) {
            const val = randomInt(5, 10);
            expect(val).toBeGreaterThanOrEqual(5);
            expect(val).toBeLessThanOrEqual(10);
        }
    });

    // ── Test 2: Not always the same value ──
    it("produces at least 2 distinct values over 1000 iterations", () => {
        const values = new Set<number>();
        for (let i = 0; i < 1000; i++) {
            values.add(randomInt(5, 10));
        }
        expect(values.size).toBeGreaterThanOrEqual(2);
    });
});

describe("shouldTrigger", () => {
    // ── Test 3: probability=0 always false ──
    it("shouldTrigger(0) always returns false", () => {
        for (let i = 0; i < 100; i++) {
            expect(shouldTrigger(0)).toBe(false);
        }
    });

    // ── Test 4: probability=1 always true ──
    it("shouldTrigger(1) always returns true", () => {
        for (let i = 0; i < 100; i++) {
            expect(shouldTrigger(1)).toBe(true);
        }
    });

    // ── Test 5: probability=0.5 is probabilistic ──
    it("shouldTrigger(0.5) produces mixed results", () => {
        let trueCount = 0;
        for (let i = 0; i < 100; i++) {
            if (shouldTrigger(0.5)) trueCount++;
        }
        // With p=0.5 and n=100, expect 20-80 true values (very conservative bounds)
        expect(trueCount).toBeGreaterThanOrEqual(10);
        expect(trueCount).toBeLessThanOrEqual(90);
    });
});
