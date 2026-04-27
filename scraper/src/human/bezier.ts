// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Cubic Bézier mouse movement
 *
 * ~60 lines, CUSTOM implementation. No ghost-cursor dependency.
 *
 * Produces non-linear, human-like mouse trajectories using:
 * - Cubic Bézier curves with randomized control points
 * - Ease-in-out timing function
 * - Per-step jitter (±3px default)
 * - Randomized step count (25-50 default)
 */

import type { Page } from "playwright";
import { randomInt, randomDelay } from "./timing.js";

/**
 * Evaluate cubic Bézier at parameter t ∈ [0,1].
 * B(t) = (1-t)³·p0 + 3·(1-t)²·t·p1 + 3·(1-t)·t²·p2 + t³·p3
 */
export function cubicBezier(
    t: number,
    p0: number,
    p1: number,
    p2: number,
    p3: number,
): number {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/**
 * Ease-in-out timing function.
 * Slow start, fast middle, slow end — mimics human wrist acceleration.
 */
export function easeInOut(t: number): number {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/**
 * Move mouse from `from` to `to` along a cubic Bézier curve.
 *
 * Control points are randomized to create natural-looking arcs.
 * Each step includes ±jitter pixels for micro-variation.
 */
export async function bezierMouseMove(
    page: Page,
    from: { x: number; y: number },
    to: { x: number; y: number },
    options?: { steps?: number; jitter?: number },
): Promise<void> {
    const steps = options?.steps ?? randomInt(25, 50);
    const jitter = options?.jitter ?? 3;

    // Randomized control points for natural arc
    const cp1x = from.x + (to.x - from.x) * 0.3 + randomInt(-80, 80);
    const cp1y = from.y + (to.y - from.y) * 0.1 + randomInt(-80, 80);
    const cp2x = from.x + (to.x - from.x) * 0.7 + randomInt(-40, 40);
    const cp2y = from.y + (to.y - from.y) * 0.9 + randomInt(-40, 40);

    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ease = easeInOut(t);
        const x = cubicBezier(ease, from.x, cp1x, cp2x, to.x) + randomInt(-jitter, jitter);
        const y = cubicBezier(ease, from.y, cp1y, cp2y, to.y) + randomInt(-jitter, jitter);
        await page.mouse.move(x, y);
        await randomDelay(5, 20);
    }
}
