// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Human-like scroll engine
 *
 * Simulates human scrolling behavior on Twitter:
 * - Random scroll distances within configured range
 * - Random pause durations between scrolls
 * - Probabilistic "read pauses" (longer pauses when "reading" a tweet)
 * - Optional Bézier mouse moves between scrolls
 * - Hard limits: max scrolls per session, max session duration
 * - Graceful stop via stop() flag
 */

import type { Page } from "playwright";
import type { ScrollConfig } from "../types/config.js";
import { randomInt, randomDelay, shouldTrigger } from "./timing.js";
import { bezierMouseMove } from "./bezier.js";

export interface ScrollResult {
    scrollCount: number;
    durationMs: number;
}

export class HumanScroller {
    private readonly page: Page;
    private readonly config: ScrollConfig;
    private stopped = false;

    constructor(page: Page, config: ScrollConfig) {
        this.page = page;
        this.config = config;
    }

    /**
     * Execute one scroll cycle:
     * 1. Optional Bézier mouse move to random position
     * 2. Wheel scroll with random distance
     * 3. Random pause (simulate reading)
     * 4. Optional longer "read pause" (probabilistic)
     */
    async scrollOnce(): Promise<void> {
        const {
            scroll_pause_min_ms,
            scroll_pause_max_ms,
            scroll_distance_min_px,
            scroll_distance_max_px,
            read_pause_probability,
            read_pause_min_ms,
            read_pause_max_ms,
            mouse_move_probability,
        } = this.config;

        // Optional mouse move (simulate cursor wandering)
        if (shouldTrigger(mouse_move_probability)) {
            const viewport = this.page.viewportSize();
            if (viewport) {
                const fromX = randomInt(100, viewport.width - 100);
                const fromY = randomInt(100, viewport.height - 100);
                const toX = randomInt(100, viewport.width - 100);
                const toY = randomInt(100, viewport.height - 100);
                await bezierMouseMove(
                    this.page,
                    { x: fromX, y: fromY },
                    { x: toX, y: toY },
                );
            }
        }

        // Scroll with random distance
        const distance = randomInt(scroll_distance_min_px, scroll_distance_max_px);
        await this.page.mouse.wheel(0, distance);

        // Normal pause between scrolls
        await randomDelay(scroll_pause_min_ms, scroll_pause_max_ms);

        // Optional longer read pause (simulates reading a tweet carefully)
        if (shouldTrigger(read_pause_probability)) {
            await randomDelay(read_pause_min_ms, read_pause_max_ms);
        }
    }

    /**
     * Run scroll loop until:
     * - stop() is called
     * - max_scrolls_per_session reached
     * - max_session_duration_ms exceeded
     *
     * Calls onIntercepted() after each scroll cycle to signal
     * the interceptor that new data may be available.
     */
    async scrollLoop(onIntercepted: () => void): Promise<ScrollResult> {
        const startTime = Date.now();
        let scrollCount = 0;

        while (!this.stopped) {
            // Check max scrolls
            if (scrollCount >= this.config.max_scrolls_per_session) {
                break;
            }

            // Check max duration
            const elapsed = Date.now() - startTime;
            if (elapsed >= this.config.max_session_duration_ms) {
                break;
            }

            await this.scrollOnce();
            scrollCount++;

            // Signal that data may have been intercepted
            onIntercepted();
        }

        return {
            scrollCount,
            durationMs: Date.now() - startTime,
        };
    }

    /**
     * Gracefully stop the scroll loop.
     * Called from SIGTERM handler or when enough data collected.
     */
    stop(): void {
        this.stopped = true;
    }
}
