// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * HumanScroller — Unit tests
 *
 * 5 test cases from spec §7.
 * Uses mock page object to verify scroll behavior.
 */

import { describe, it, expect, vi } from "vitest";
import { HumanScroller } from "../../src/human/scroller.js";
import type { ScrollConfig } from "../../src/types/config.js";

/** Create a mock page with spied mouse methods */
function createMockPage() {
    return {
        mouse: {
            move: vi.fn(async () => {}),
            wheel: vi.fn(async () => {}),
        },
        viewportSize: vi.fn(() => ({ width: 1920, height: 1080 })),
    };
}

/** Minimal fast config for testing (minimal delays) */
const FAST_CONFIG: ScrollConfig = {
    scroll_pause_min_ms: 1,
    scroll_pause_max_ms: 2,
    scroll_distance_min_px: 300,
    scroll_distance_max_px: 800,
    read_pause_probability: 0,        // no read pauses in tests
    read_pause_min_ms: 1,
    read_pause_max_ms: 2,
    mouse_move_probability: 0,        // no mouse moves in tests
    max_scrolls_per_session: 5,
    max_session_duration_ms: 60_000,
    cooldown_between_targets_ms_min: 1,
    cooldown_between_targets_ms_max: 2,
};

describe("HumanScroller", () => {
    // ── Test 1: scrollOnce() calls mouse.wheel ──
    it("scrollOnce() triggers mouse.wheel", async () => {
        const mockPage = createMockPage();
        const scroller = new HumanScroller(mockPage as any, FAST_CONFIG);

        await scroller.scrollOnce();

        expect(mockPage.mouse.wheel).toHaveBeenCalledTimes(1);
    });

    // ── Test 2: Scroll distance in configured range ──
    it("scroll distance is within configured range", async () => {
        const mockPage = createMockPage();
        const scroller = new HumanScroller(mockPage as any, FAST_CONFIG);

        await scroller.scrollOnce();

        // mouse.wheel is called with (deltaX, deltaY)
        const [, deltaY] = mockPage.mouse.wheel.mock.calls[0]!;
        expect(deltaY).toBeGreaterThanOrEqual(FAST_CONFIG.scroll_distance_min_px);
        expect(deltaY).toBeLessThanOrEqual(FAST_CONFIG.scroll_distance_max_px);
    });

    // ── Test 3: stop() terminates scrollLoop early ──
    it("stop() terminates scrollLoop before max scrolls", async () => {
        const mockPage = createMockPage();
        const config = { ...FAST_CONFIG, max_scrolls_per_session: 100 };
        const scroller = new HumanScroller(mockPage as any, config);

        // Stop after a short delay (let 1-2 scrolls execute)
        setTimeout(() => scroller.stop(), 50);

        const result = await scroller.scrollLoop(() => {});

        // Should have stopped well before 100 scrolls
        expect(result.scrollCount).toBeLessThan(100);
        expect(result.scrollCount).toBeGreaterThanOrEqual(1);
    });

    // ── Test 4: max_scrolls_per_session respected ──
    it("stops at max_scrolls_per_session limit", async () => {
        const mockPage = createMockPage();
        const config = { ...FAST_CONFIG, max_scrolls_per_session: 3 };
        const scroller = new HumanScroller(mockPage as any, config);

        const result = await scroller.scrollLoop(() => {});

        expect(result.scrollCount).toBe(3);
        expect(mockPage.mouse.wheel).toHaveBeenCalledTimes(3);
    });

    // ── Test 5: Read pause triggered probabilistically ──
    it("read pause affects timing when probability=1", async () => {
        const mockPage = createMockPage();

        // Config with ALWAYS read pause but very short delays
        const configWithReadPause: ScrollConfig = {
            ...FAST_CONFIG,
            max_scrolls_per_session: 1,
            read_pause_probability: 1.0,
            read_pause_min_ms: 50,
            read_pause_max_ms: 60,
        };

        // Config with NEVER read pause
        const configWithoutReadPause: ScrollConfig = {
            ...FAST_CONFIG,
            max_scrolls_per_session: 1,
            read_pause_probability: 0,
        };

        // Measure with read pause
        const scrollerWith = new HumanScroller(mockPage as any, configWithReadPause);
        const startWith = Date.now();
        await scrollerWith.scrollLoop(() => {});
        const durationWith = Date.now() - startWith;

        // Measure without read pause
        const scrollerWithout = new HumanScroller(createMockPage() as any, configWithoutReadPause);
        const startWithout = Date.now();
        await scrollerWithout.scrollLoop(() => {});
        const durationWithout = Date.now() - startWithout;

        // With read pause (50-60ms) should be noticeably longer
        // Allow for timing variance — just check it's at least 30ms longer
        expect(durationWith).toBeGreaterThan(durationWithout + 20);
    });

    // ── Extra: onIntercepted callback is called per scroll ──
    it("calls onIntercepted callback after each scroll", async () => {
        const mockPage = createMockPage();
        const config = { ...FAST_CONFIG, max_scrolls_per_session: 3 };
        const scroller = new HumanScroller(mockPage as any, config);

        let callCount = 0;
        await scroller.scrollLoop(() => { callCount++; });

        expect(callCount).toBe(3);
    });
});
