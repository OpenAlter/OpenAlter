// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Bézier mouse movement — Unit tests
 *
 * 6 test cases from spec §7.
 * Uses mock page object for bezierMouseMove.
 */

import { describe, it, expect, vi } from "vitest";
import { cubicBezier, easeInOut, bezierMouseMove } from "../../src/human/bezier.js";

describe("cubicBezier", () => {
    // ── Test 1: cubicBezier(0, ...) = p0 ──
    it("returns p0 at t=0", () => {
        expect(cubicBezier(0, 100, 200, 300, 400)).toBe(100);
        expect(cubicBezier(0, 0, 50, 75, 100)).toBe(0);
    });

    // ── Test 2: cubicBezier(1, ...) = p3 ──
    it("returns p3 at t=1", () => {
        expect(cubicBezier(1, 100, 200, 300, 400)).toBe(400);
        expect(cubicBezier(1, 0, 50, 75, 100)).toBe(100);
    });

    // ── Test 3: cubicBezier(0.5, ...) ≠ linear midpoint ──
    it("produces non-linear result at t=0.5 (not simple midpoint)", () => {
        // With truly asymmetric control points, result differs from linear midpoint
        const p0 = 0;
        const p1 = 10;  // pulled toward start
        const p2 = 20;  // also pulled toward start (asymmetric)
        const p3 = 100;
        const midValue = cubicBezier(0.5, p0, p1, p2, p3);

        // Linear midpoint = (0 + 100) / 2 = 50
        // Asymmetric control points should pull the curve away from 50
        expect(midValue).not.toBe(50);
        // Value should be below 50 since both control points are closer to p0
        expect(midValue).toBeLessThan(50);
    });
});

describe("easeInOut", () => {
    // ── Test 4: Boundary values ──
    it("easeInOut(0) = 0 and easeInOut(1) = 1", () => {
        expect(easeInOut(0)).toBe(0);
        expect(easeInOut(1)).toBe(1);
    });

    // ── Test 5: Symmetry at t=0.5 ──
    it("easeInOut(0.5) = 0.5", () => {
        expect(easeInOut(0.5)).toBe(0.5);
    });
});

describe("bezierMouseMove", () => {
    // ── Test 6: Generated steps count matches config ──
    it("moves mouse the specified number of steps", async () => {
        const moveCalls: Array<{ x: number; y: number }> = [];
        const mockPage = {
            mouse: {
                move: vi.fn(async (x: number, y: number) => {
                    moveCalls.push({ x, y });
                }),
            },
        };

        const steps = 10;
        await bezierMouseMove(
            mockPage as any,
            { x: 0, y: 0 },
            { x: 500, y: 500 },
            { steps, jitter: 0 },
        );

        // steps + 1 because loop is 0..steps inclusive
        expect(mockPage.mouse.move).toHaveBeenCalledTimes(steps + 1);
    });

    it("trajectory is non-linear (not a straight line)", async () => {
        const points: Array<{ x: number; y: number }> = [];
        const mockPage = {
            mouse: {
                move: vi.fn(async (x: number, y: number) => {
                    points.push({ x, y });
                }),
            },
        };

        await bezierMouseMove(
            mockPage as any,
            { x: 0, y: 0 },
            { x: 1000, y: 1000 },
            { steps: 20, jitter: 0 },
        );

        // In a perfectly straight line from (0,0) to (1000,1000),
        // each point would have x ≈ y. With Bézier control points,
        // at least some points should deviate significantly.
        let deviations = 0;
        for (const p of points) {
            if (Math.abs(p.x - p.y) > 50) {
                deviations++;
            }
        }

        // With randomized control points, we expect non-trivial deviations
        expect(deviations).toBeGreaterThan(0);
    });
});
