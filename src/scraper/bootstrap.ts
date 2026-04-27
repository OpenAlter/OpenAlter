// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 IPC Bridge — Scraper bootstrap
 *
 * Builds the NDJSON payload written to the scraper container's stdin:
 * one `inject_credentials` line, one `scrape_feed` line. Commands match
 * `scraper/src/ipc/protocol.ts` (cmd-discriminated).
 *
 * SI-20: cookie values are never logged (audit carries credential_id only).
 * SI-21: scope enforced via CredentialManager.getForIPC(id, "scraper").
 *
 * @module scraper/bootstrap
 */

import { randomUUID } from "node:crypto";

import type { CredentialManager } from "../credentials/manager.js";
import { CredentialScopeError } from "../credentials/types.js";
import type { AuditFunction } from "../core/audit.js";

export interface ScraperBootstrapOptions {
    credentialManager: CredentialManager;
    audit?: AuditFunction;
    /** Max posts to scrape in the session. Default 200 (matches scraper zod default). */
    maxPosts?: number;
}

export interface BrowserFingerprintPayload {
    user_agent: string;
    viewport: { width: number; height: number };
    timezone: string;
    locale: string;
}

// Chrome 131 on Linux x86_64 — matches the playwright base image.
// Timezone/locale chosen to blend with the default Docker network egress
// rather than leak a specific operator region.
const DEFAULT_FINGERPRINT: BrowserFingerprintPayload = {
    user_agent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1920, height: 1080 },
    timezone: "Europe/Prague",
    locale: "en-US",
};

/**
 * Assemble the stdin payload for a scraper session.
 * Returns an NDJSON string with two lines (no trailing newline —
 * IpcManager appends one when writing).
 *
 * Throws if twitter_session is missing or not parseable as a cookie
 * array. Scope violations bubble up as CredentialScopeError.
 */
export function buildScraperBootstrap(
    options: ScraperBootstrapOptions,
): string {
    const { credentialManager, audit, maxPosts = 200 } = options;

    // ── twitter_session: scope-checked, parsed as cookie array ─────────
    let cookiesJson: string;
    try {
        cookiesJson = credentialManager.getForIPC("twitter_session", "scraper");
    } catch (err) {
        if (err instanceof CredentialScopeError) throw err;
        throw new Error("twitter_session credential not found");
    }

    let cookies: unknown;
    try {
        cookies = JSON.parse(cookiesJson);
    } catch {
        throw new Error(
            "twitter_session is not valid JSON — re-authenticate to refresh",
        );
    }
    if (!Array.isArray(cookies) || cookies.length === 0) {
        throw new Error(
            "twitter_session contains no cookies — re-authenticate",
        );
    }

    audit?.({
        actor: "system",
        action: "credential.ipc_delivered",
        target: "twitter_session",
        metadata: { credential_id: "twitter_session" },
    });

    const injectCredentials = {
        cmd: "inject_credentials",
        request_id: randomUUID(),
        platform: "twitter",
        cookies,
        fingerprint: DEFAULT_FINGERPRINT,
    };

    const scrapeFeed = {
        cmd: "scrape_feed",
        request_id: randomUUID(),
        platform: "twitter",
        targets: [{ type: "home_feed" }],
        max_posts: maxPosts,
    };

    return `${JSON.stringify(injectCredentials)}\n${JSON.stringify(scrapeFeed)}`;
}
