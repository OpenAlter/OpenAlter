// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Web Sanitization
 *
 * Standalone utility module — no external dependencies.
 *
 * sanitizeText:  strip HTML, normalize whitespace, remove zero-width chars, truncate
 * sanitizeUrl:   strip tracking params
 * resolveTcoUrl: follow t.co redirects (fetch + Location header, with cache)
 * stripTrackingParams: remove utm_*, fbclid, gclid, ref_src, ref_url
 */

const MAX_TEXT_LENGTH = 5000;

/** Tracking parameters to remove from URLs */
const TRACKING_PARAMS = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
    "ref_src",
    "ref_url",
];

/** Zero-width characters to strip from text */
const ZERO_WIDTH_REGEX = /[\u200B\uFEFF\u200C\u200D]/g;

/** HTML tag regex */
const HTML_TAG_REGEX = /<[^>]*>/g;

/** Multiple whitespace → single space (preserves newlines) */
const MULTI_SPACE_REGEX = /[^\S\n]+/g;

// ── t.co resolution cache ──
const tcoCache = new Map<string, string>();

/**
 * Strip tracking parameters from a URL.
 * Preserves all other query parameters and URL structure.
 */
export function stripTrackingParams(url: string): string {
    try {
        const parsed = new URL(url);
        for (const param of TRACKING_PARAMS) {
            parsed.searchParams.delete(param);
        }
        // Also strip any remaining utm_* params (utm_id, etc.)
        for (const key of [...parsed.searchParams.keys()]) {
            if (key.startsWith("utm_")) {
                parsed.searchParams.delete(key);
            }
        }
        return parsed.toString();
    } catch {
        // Invalid URL — return as-is
        return url;
    }
}

/**
 * Sanitize a URL: strip tracking params.
 */
export function sanitizeUrl(url: string): string {
    return stripTrackingParams(url);
}

/**
 * Sanitize text content:
 * 1. Strip HTML tags
 * 2. Remove zero-width characters
 * 3. Normalize whitespace (collapse multiple spaces, keep newlines)
 * 4. Trim
 * 5. Truncate to 5000 characters
 */
export function sanitizeText(text: string): string {
    let result = text;

    // 1. Strip HTML tags
    result = result.replace(HTML_TAG_REGEX, "");

    // 2. Remove zero-width characters
    result = result.replace(ZERO_WIDTH_REGEX, "");

    // 3. Normalize whitespace (collapse multiple spaces, preserve newlines)
    result = result.replace(MULTI_SPACE_REGEX, " ");

    // 4. Trim
    result = result.trim();

    // 5. Truncate
    if (result.length > MAX_TEXT_LENGTH) {
        result = result.slice(0, MAX_TEXT_LENGTH);
    }

    return result;
}

/**
 * Resolve a t.co short URL to its destination.
 *
 * Uses fetch with redirect: 'manual' to read the Location header.
 * Results are cached to avoid repeated fetches.
 *
 * On failure (network error, no redirect), returns the original URL.
 */
export async function resolveTcoUrl(shortUrl: string): Promise<string> {
    // Check cache first
    const cached = tcoCache.get(shortUrl);
    if (cached) return cached;

    try {
        const response = await fetch(shortUrl, {
            method: "HEAD",
            redirect: "manual",
        });

        const location = response.headers.get("location");
        if (location) {
            // Strip tracking params from resolved URL too
            const clean = stripTrackingParams(location);
            tcoCache.set(shortUrl, clean);
            return clean;
        }
    } catch {
        // Network error — return original
    }

    return shortUrl;
}
