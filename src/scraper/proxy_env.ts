// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 1 — Proxy Environment Builder
 *
 * Builds HTTP_PROXY/HTTPS_PROXY environment variables for Docker container.
 * Resolves proxy credentials from CredentialManager.
 *
 * SI-26: Proxy credentials delivered to Docker ONLY via env vars —
 *        never via stdin, mounted files, or container args.
 *
 * @module scraper/proxy_env
 */

import type { CredentialManager } from "../credentials/manager.js";

// ============================================================
// TYPES
// ============================================================

export interface ProxyEnvResult {
    /** Environment variables to inject into Docker container. */
    env: Record<string, string>;
    /** Whether a proxy URL was successfully resolved and configured. */
    proxyConfigured: boolean;
}

// ============================================================
// buildProxyEnv
// ============================================================

/**
 * Build Docker environment variables for proxy configuration.
 *
 * Proxy value from CredentialManager can be:
 *   - JSON string: '{"url":"http://user:pass@host:port"}'
 *   - Plain URL string: 'http://user:pass@host:port'
 *
 * Returns { env: {}, proxyConfigured: false } if proxyValue is undefined or empty.
 *
 * Always sets NO_PROXY='localhost,127.0.0.1' when proxy is configured
 * to prevent proxying local traffic.
 */
export function buildProxyEnv(proxyValue: string | undefined): ProxyEnvResult {
    if (!proxyValue) {
        return { env: {}, proxyConfigured: false };
    }

    let proxyUrl: string;
    try {
        const parsed = JSON.parse(proxyValue) as { url?: string };
        proxyUrl = parsed.url ?? proxyValue;
    } catch {
        // Not JSON — treat as plain URL string
        proxyUrl = proxyValue;
    }

    return {
        env: {
            HTTP_PROXY: proxyUrl,
            HTTPS_PROXY: proxyUrl,
            NO_PROXY: "localhost,127.0.0.1",
        },
        proxyConfigured: true,
    };
}

// ============================================================
// resolveProxyUrl
// ============================================================

/**
 * Resolve proxy credential value from CredentialManager.
 *
 * Priority:
 * 1. CredentialManager 'proxy' credential (if exists and active)
 * 2. undefined (no proxy configured)
 *
 * Note: PlatformConfig.proxy exists in platforms.yaml but is NOT used here.
 * CredentialManager is the single source of truth for credentials.
 *
 * Never throws — all error paths return undefined:
 * - CredentialScopeError (scope denied)
 * - Error('Credential not found') (proxy not configured)
 * - Any unexpected error
 */
export function resolveProxyUrl(
    credentialManager: CredentialManager,
): string | undefined {
    try {
        return credentialManager.getForIPC("proxy", "scraper");
    } catch {
        // Credential not found, scope denied, or any other error
        // Proxy is optional — gracefully return undefined
        return undefined;
    }
}
