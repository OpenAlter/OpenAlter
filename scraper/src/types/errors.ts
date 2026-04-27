// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Error codes
 */

export enum ErrorCode {
    AUTH_EXPIRED = "AUTH_EXPIRED",
    RATE_LIMITED = "RATE_LIMITED",
    CAPTCHA_DETECTED = "CAPTCHA_DETECTED",
    NETWORK_ERROR = "NETWORK_ERROR",
    PARSE_ERROR = "PARSE_ERROR",
    BROWSER_CRASH = "BROWSER_CRASH",
    TIMEOUT = "TIMEOUT",
    INVALID_COMMAND = "INVALID_COMMAND",
}

/** Core-side command timeouts (for reference — implemented in Core, not Scraper) */
export const COMMAND_TIMEOUTS_MS = {
    inject_credentials: 30_000,
    scrape_feed: 900_000,       // 15 min
    scrape_comments: 300_000,   // 5 min
    stop: 10_000,
} as const;
