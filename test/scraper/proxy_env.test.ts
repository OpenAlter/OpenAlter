// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 1 — Proxy Environment Builder Tests
 *
 * 8 tests covering buildProxyEnv() and resolveProxyUrl().
 * AC-3: Proxy credential from CredentialManager used for HTTP_PROXY env var.
 * AC-4: HTTP_PROXY and HTTPS_PROXY set in Docker env when proxy credential configured.
 */

import { describe, it, expect, vi } from "vitest";

import { buildProxyEnv, resolveProxyUrl } from "../../src/scraper/proxy_env.js";
import type { CredentialManager } from "../../src/credentials/manager.js";
import { CredentialScopeError } from "../../src/credentials/types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Create a mock CredentialManager with custom getForIPC behavior.
 * Only getForIPC is needed for resolveProxyUrl().
 */
function mockCredentialManager(
    getForIPCImpl: (id: string, consumer: string) => string,
): CredentialManager {
    return {
        getForIPC: vi.fn().mockImplementation(getForIPCImpl),
    } as unknown as CredentialManager;
}

// ===========================================================================
// buildProxyEnv
// ===========================================================================

describe("Shell 14 M1 — buildProxyEnv", () => {
    it("Test #1: JSON proxy value → HTTP_PROXY set to parsed url", () => {
        const result = buildProxyEnv(
            '{"url":"http://user:pass@proxy.example.com:8080"}',
        );
        expect(result.proxyConfigured).toBe(true);
        expect(result.env.HTTP_PROXY).toBe(
            "http://user:pass@proxy.example.com:8080",
        );
    });

    it("Test #2: plain URL string → HTTP_PROXY set directly", () => {
        const result = buildProxyEnv("http://proxy.example.com:3128");
        expect(result.proxyConfigured).toBe(true);
        expect(result.env.HTTP_PROXY).toBe("http://proxy.example.com:3128");
    });

    it("Test #3: undefined → empty env, proxyConfigured false", () => {
        const result = buildProxyEnv(undefined);
        expect(result.proxyConfigured).toBe(false);
        expect(Object.keys(result.env)).toHaveLength(0);
    });

    it("Test #4: HTTPS_PROXY is identical to HTTP_PROXY", () => {
        const result = buildProxyEnv("http://proxy.example.com:3128");
        expect(result.env.HTTPS_PROXY).toBe(result.env.HTTP_PROXY);
        expect(result.env.HTTPS_PROXY).toBe("http://proxy.example.com:3128");
    });

    it("Test #5: NO_PROXY always set to 'localhost,127.0.0.1' when proxy configured", () => {
        const result = buildProxyEnv("http://proxy.example.com:3128");
        expect(result.env.NO_PROXY).toBe("localhost,127.0.0.1");
    });

    it("Test #5b: NO_PROXY NOT set when no proxy configured", () => {
        const result = buildProxyEnv(undefined);
        expect(result.env.NO_PROXY).toBeUndefined();
    });

    it("Test #1b: JSON without url field → falls back to raw JSON string", () => {
        const raw = '{"host":"proxy.example.com","port":8080}';
        const result = buildProxyEnv(raw);
        expect(result.proxyConfigured).toBe(true);
        // No .url field → falls back to raw string
        expect(result.env.HTTP_PROXY).toBe(raw);
    });

    it("Test #3b: empty string → proxyConfigured false", () => {
        const result = buildProxyEnv("");
        expect(result.proxyConfigured).toBe(false);
        expect(Object.keys(result.env)).toHaveLength(0);
    });
});

// ===========================================================================
// resolveProxyUrl
// ===========================================================================

describe("Shell 14 M1 — resolveProxyUrl", () => {
    it("Test #6: proxy credential exists → returns URL string", () => {
        const cm = mockCredentialManager(
            () => "http://proxy.example.com:3128",
        );
        const result = resolveProxyUrl(cm);
        expect(result).toBe("http://proxy.example.com:3128");
        expect(cm.getForIPC).toHaveBeenCalledWith("proxy", "scraper");
    });

    it("Test #7: proxy credential not found → returns undefined", () => {
        // getForIPC throws Error("Credential 'proxy' not found")
        const cm = mockCredentialManager(() => {
            throw new Error("Credential 'proxy' not found");
        });
        const result = resolveProxyUrl(cm);
        expect(result).toBeUndefined();
    });

    it("Test #8: CredentialScopeError → returns undefined gracefully", () => {
        const cm = mockCredentialManager(() => {
            throw new CredentialScopeError("proxy", "scraper");
        });
        const result = resolveProxyUrl(cm);
        expect(result).toBeUndefined();
    });

    it("Test #8b: unexpected error type → returns undefined (never throws)", () => {
        const cm = mockCredentialManager(() => {
            throw new TypeError("unexpected internal error");
        });
        const result = resolveProxyUrl(cm);
        expect(result).toBeUndefined();
    });
});
