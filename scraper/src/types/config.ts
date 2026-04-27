// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Configuration types
 *
 * ScrollConfig, TimingProfile, BrowserFingerprint, ScrapeTarget
 */

import { z } from "zod";

// ── ScrollConfig ──

export const ScrollConfigSchema = z.object({
    scroll_pause_min_ms: z.number().int().default(2000),
    scroll_pause_max_ms: z.number().int().default(6000),
    scroll_distance_min_px: z.number().int().default(300),
    scroll_distance_max_px: z.number().int().default(800),
    read_pause_probability: z.number().min(0).max(1).default(0.15),
    read_pause_min_ms: z.number().int().default(5000),
    read_pause_max_ms: z.number().int().default(15000),
    mouse_move_probability: z.number().min(0).max(1).default(0.3),
    max_scrolls_per_session: z.number().int().default(100),
    max_session_duration_ms: z.number().int().default(300_000),
    cooldown_between_targets_ms_min: z.number().int().default(10_000),
    cooldown_between_targets_ms_max: z.number().int().default(30_000),
});

export type ScrollConfig = z.infer<typeof ScrollConfigSchema>;

// ── TimingProfile ──

export const TimingProfileSchema = z.object({
    key_press_min_ms: z.number().int().default(50),
    key_press_max_ms: z.number().int().default(150),
    click_delay_min_ms: z.number().int().default(100),
    click_delay_max_ms: z.number().int().default(300),
    page_load_wait_ms: z.number().int().default(3000),
});

export type TimingProfile = z.infer<typeof TimingProfileSchema>;

// ── BrowserFingerprint ──

export const BrowserFingerprintSchema = z.object({
    user_agent: z.string(),
    viewport: z.object({
        width: z.number().int().default(1920),
        height: z.number().int().default(1080),
    }),
    timezone: z.string().default("Europe/Prague"),
    locale: z.string().default("cs-CZ"),
});

export type BrowserFingerprint = z.infer<typeof BrowserFingerprintSchema>;

// ── ScrapeTarget ──

export const ScrapeTargetSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("home_feed") }),
    z.object({ type: z.literal("home_latest") }),
    z.object({ type: z.literal("list"), list_id: z.string() }),
    z.object({ type: z.literal("search"), query: z.string() }),
    z.object({ type: z.literal("bookmarks") }),
    z.object({ type: z.literal("user_profile"), username: z.string() }),
]);

export type ScrapeTarget = z.infer<typeof ScrapeTargetSchema>;
