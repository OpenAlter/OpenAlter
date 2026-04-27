// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: log sanitization for HTTP headers.
 *
 * Redacts Authorization / Cookie / x-api-key before any log call, keeping only
 * the "Bearer <8char>…" prefix for correlation. Never the full token.
 */

const SENSITIVE_HEADERS = new Set([
    "authorization",
    "cookie",
    "set-cookie",
    "proxy-authorization",
    "x-api-key",
    "x-auth-token",
]);

export type Headers = Record<string, string | string[] | undefined>;

/**
 * Extract the short correlation prefix from a bearer value without revealing
 * the full token. For non-Bearer values returns a generic redaction marker.
 */
function summarizeAuthorization(value: string): string {
    const match = /^Bearer\s+(\S+)/i.exec(value);
    if (!match) return "<redacted>";
    const token = match[1];
    return `Bearer ${token.slice(0, 8)}…`;
}

export function sanitizeForLog(headers: Headers | undefined | null): Record<string, string | string[]> {
    if (!headers) return {};
    const out: Record<string, string | string[]> = {};
    for (const [rawKey, raw] of Object.entries(headers)) {
        if (raw === undefined) continue;
        const key = rawKey.toLowerCase();
        if (SENSITIVE_HEADERS.has(key)) {
            if (key === "authorization" && typeof raw === "string") {
                out[rawKey] = summarizeAuthorization(raw);
            } else {
                out[rawKey] = "<redacted>";
            }
            continue;
        }
        out[rawKey] = raw;
    }
    return out;
}

/** Extract the token prefix (first 8 chars) from a bearer header, or null. */
export function tokenPrefixFromAuthorization(value: string | undefined | null): string | null {
    if (!value) return null;
    const match = /^Bearer\s+(\S+)/i.exec(value);
    if (!match) return null;
    return match[1].slice(0, 8);
}
