// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Default browser fingerprint
 *
 * Provides a realistic Chrome user-agent and viewport configuration.
 * Used when Core doesn't send a specific fingerprint in inject_credentials.
 */

import type { BrowserFingerprint } from "../types/config.js";

/**
 * Default fingerprint matching a real Chrome 125 on Windows 10.
 * This is the most common browser/OS combo on Twitter.
 */
export const DEFAULT_FINGERPRINT: BrowserFingerprint = {
    user_agent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
    viewport: {
        width: 1920,
        height: 1080,
    },
    timezone: "Europe/Prague",
    locale: "cs-CZ",
};

/**
 * Merge partial fingerprint with defaults.
 */
export function resolveFingerprint(
    partial?: Partial<BrowserFingerprint>,
): BrowserFingerprint {
    if (!partial) return DEFAULT_FINGERPRINT;

    return {
        user_agent: partial.user_agent ?? DEFAULT_FINGERPRINT.user_agent,
        viewport: {
            width: partial.viewport?.width ?? DEFAULT_FINGERPRINT.viewport.width,
            height: partial.viewport?.height ?? DEFAULT_FINGERPRINT.viewport.height,
        },
        timezone: partial.timezone ?? DEFAULT_FINGERPRINT.timezone,
        locale: partial.locale ?? DEFAULT_FINGERPRINT.locale,
    };
}
