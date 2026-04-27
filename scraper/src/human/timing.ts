// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Randomized timing utilities
 *
 * Pure utility functions, no side effects beyond setTimeout.
 * Used by bezier.ts and scroller.ts for human-like delays.
 */

/**
 * Random integer in [min, max] (inclusive both ends).
 */
export function randomInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Wait for a random duration between minMs and maxMs.
 */
export function randomDelay(minMs: number, maxMs: number): Promise<void> {
    const ms = randomInt(minMs, maxMs);
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Returns true with the given probability (0..1).
 * probability=0 → always false
 * probability=1 → always true
 */
export function shouldTrigger(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return Math.random() < probability;
}
