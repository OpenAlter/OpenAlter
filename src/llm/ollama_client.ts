// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 3 — OllamaClient
 *
 * HTTP client for the Ollama REST API. Pure networking layer —
 * no retry logic, no business logic, no sanitization.
 *
 * Implements:
 * - specs/shell2-scope-module3-ollama-client.md
 * - TB-3 (SI-02): Network mode enforcement in constructor
 * - trust-boundaries.md §7.1 (local_only mode)
 *
 * @module llm
 */

// ═══════════════════════════════════════════════════════════════
// Error Classes
// ═══════════════════════════════════════════════════════════════

/**
 * HTTP error from Ollama API (4xx/5xx status codes).
 * Includes status code and response body for downstream diagnostics.
 */
export class OllamaHttpError extends Error {
    constructor(
        public readonly statusCode: number,
        public readonly responseBody: string,
        message: string,
    ) {
        super(message);
        this.name = "OllamaHttpError";
    }
}

/** Connection refused — Ollama server not reachable. */
export class OllamaConnectionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "OllamaConnectionError";
    }
}

/** Request timed out — AbortController signal fired. */
export class OllamaTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "OllamaTimeoutError";
    }
}

/** Malformed JSON in response body. */
export class OllamaParseError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "OllamaParseError";
    }
}

// ═══════════════════════════════════════════════════════════════
// Types & Interfaces
// ═══════════════════════════════════════════════════════════════

/** JSON Schema type for Structured Outputs (Ollama 0.5+). */
export type JsonSchema = Record<string, unknown>;

/** OllamaClient constructor configuration. */
export interface OllamaClientConfig {
    baseUrl?: string;
    timeoutChatMs?: number;
    timeoutEmbedMs?: number;
    /**
     * Network mode from ConfigManager.getOperatorConfig().security.network_mode.
     * Defaults to "local_only" (secure default).
     * In "local_only" or "paranoid" mode, base_url must point to localhost.
     */
    networkMode?: string;
}

/** Chat completion request. */
export interface OllamaChatRequest {
    model: string;
    messages: Array<{
        role: "system" | "user" | "assistant";
        content: string;
    }>;
    /** Structured Outputs: full JSON Schema (Ollama 0.5+) or "json" string (fallback). */
    format?: JsonSchema | "json";
    /** Always false for PoC — no streaming. */
    stream: false;
    /** 0 = immediately release model from VRAM after request. */
    keep_alive?: number | string;
    options?: {
        temperature?: number;
        /** MAX output tokens — REQUIRED. Without it, local models hang for 15min. */
        num_predict: number;
    };
}

/** Chat completion response. */
export interface OllamaChatResponse {
    message: {
        role: "assistant";
        content: string;
    };
    done: boolean;
    /** Total request duration in nanoseconds. */
    total_duration: number;
    /** Output token count — preserved for downstream audit logging. */
    eval_count: number;
    /** Input token count — preserved for downstream audit logging. */
    prompt_eval_count: number;
}

/** Embedding request. */
export interface OllamaEmbeddingRequest {
    model: string;
    input: string;
    keep_alive?: number | string;
}

/** Raw embedding response from Ollama API. */
export interface OllamaEmbeddingResponse {
    embeddings: number[][];
}

/** Health check response with capability detection. */
export interface OllamaHealthResponse {
    ok: boolean;
    /** Locally available model names. */
    models: string[];
    /** Ollama version (null if unparseable or endpoint missing). */
    version: string | null;
}

// ═══════════════════════════════════════════════════════════════
// OllamaClient
// ═══════════════════════════════════════════════════════════════

/** Localhost hostnames allowed in local_only/paranoid mode (TB-3). */
const LOCALHOST_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

/** Hardcoded timeout for health, unload, and ps endpoints (ms). */
const UTILITY_TIMEOUT_MS = 5000;

export class OllamaClient {
    private readonly baseUrl: string;
    private readonly timeoutChatMs: number;
    private readonly timeoutEmbedMs: number;

    constructor(config: OllamaClientConfig = {}) {
        const baseUrl = (config.baseUrl ?? "http://127.0.0.1:11434").replace(
            /\/+$/,
            "",
        );
        const networkMode = config.networkMode ?? "local_only";

        // TB-3 enforcement (SI-02, trust-boundaries §7.1)
        // MUST validate BEFORE any HTTP request — fail-fast on construction.
        this.validateBaseUrl(baseUrl, networkMode);

        this.baseUrl = baseUrl;
        this.timeoutChatMs = config.timeoutChatMs ?? 30_000;
        this.timeoutEmbedMs = config.timeoutEmbedMs ?? 10_000;
    }

    // ── Core Methods ──────────────────────────────────────────

    /**
     * LLM chat completion.
     *
     * @throws {Error} If options.num_predict is missing (prevents 15min hang)
     * @throws {OllamaHttpError} On HTTP 4xx/5xx
     * @throws {OllamaConnectionError} On connection refused
     * @throws {OllamaTimeoutError} On timeout
     * @throws {OllamaParseError} On malformed JSON response
     */
    async chat(
        request: OllamaChatRequest,
        options?: { signal?: AbortSignal },
    ): Promise<OllamaChatResponse> {
        if (request.options?.num_predict == null) {
            throw new Error(
                "OllamaClient.chat(): options.num_predict is REQUIRED. " +
                "Without it, local models may ignore stop tokens and generate " +
                "whitespace up to 8k tokens (15min hang).",
            );
        }
        return this.request<OllamaChatResponse>(
            "/api/chat",
            request,
            this.timeoutChatMs,
            options?.signal,
        );
    }

    /**
     * Generate embeddings, returned as Float32Array.
     *
     * @throws {OllamaHttpError|OllamaConnectionError|OllamaTimeoutError|OllamaParseError}
     */
    async embed(
        request: OllamaEmbeddingRequest,
        options?: { signal?: AbortSignal },
    ): Promise<Float32Array> {
        const response = await this.request<OllamaEmbeddingResponse>(
            "/api/embed",
            request,
            this.timeoutEmbedMs,
            options?.signal,
        );

        if (
            !response.embeddings ||
            !Array.isArray(response.embeddings) ||
            response.embeddings.length === 0
        ) {
            throw new OllamaParseError(
                "OllamaClient.embed(): response.embeddings is empty or missing",
            );
        }

        return new Float32Array(response.embeddings[0]);
    }

    // ── VRAM Management ───────────────────────────────────────

    /**
     * Unload a model from VRAM.
     *
     * ⚠️ Uses POST /api/chat with keep_alive: 0 because Ollama does NOT have
     * a dedicated unload/evict endpoint. An empty chat request with keep_alive: 0
     * is the documented way to tell Ollama "release this model from VRAM".
     * The unload itself is async on the server side.
     */
    async unloadModel(
        modelName: string,
        options?: { signal?: AbortSignal },
    ): Promise<void> {
        await this.request<unknown>(
            "/api/chat",
            {
                model: modelName,
                messages: [],
                keep_alive: 0,
                stream: false,
            },
            UTILITY_TIMEOUT_MS,
            options?.signal,
        );
    }

    // ── Health & Capability Detection ─────────────────────────

    /**
     * Check Ollama server health, list available models, and detect version.
     *
     * Version detection strategy:
     * - Primary: GET /api/version → { "version": "0.5.1" }
     * - If /api/version fails (older Ollama), version = null
     *
     * On any error: returns { ok: false, models: [], version: null }
     */
    async healthCheck(): Promise<OllamaHealthResponse> {
        try {
            // Fetch model list
            const tagsResponse = await this.request<{
                models?: Array<{ name?: string }>;
            }>("/api/tags", null, UTILITY_TIMEOUT_MS);

            const models = (tagsResponse.models ?? [])
                .map((m) => m.name ?? "")
                .filter((n) => n.length > 0);

            // Fetch version (may fail on older Ollama)
            let version: string | null = null;
            try {
                const versionResponse = await this.request<{
                    version?: string;
                }>("/api/version", null, UTILITY_TIMEOUT_MS);
                version = versionResponse.version ?? null;
            } catch {
                // Older Ollama may not have /api/version — version stays null
            }

            return { ok: true, models, version };
        } catch {
            return { ok: false, models: [], version: null };
        }
    }

    /**
     * Check if a model is currently loaded in VRAM.
     */
    async isModelLoaded(modelName: string): Promise<boolean> {
        try {
            const response = await this.request<{
                models?: Array<{ name?: string }>;
            }>("/api/ps", null, UTILITY_TIMEOUT_MS);

            return (response.models ?? []).some(
                (m) => m.name === modelName,
            );
        } catch {
            return false;
        }
    }

    // ── Private: Shared HTTP Logic ────────────────────────────

    /**
     * Shared HTTP request handler for all Ollama API calls.
     *
     * - POST when body is non-null, GET otherwise.
     * - AbortController + setTimeout for timeout enforcement.
     * - clearTimeout in finally block to prevent timer leaks.
     *
     * Error classification:
     * - Connection refused → OllamaConnectionError
     * - Abort/timeout → OllamaTimeoutError
     * - HTTP 4xx/5xx → OllamaHttpError (with status code + body)
     * - JSON parse failure → OllamaParseError
     */
    private async request<T>(
        path: string,
        body: unknown,
        timeoutMs: number,
        externalSignal?: AbortSignal,
    ): Promise<T> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        // Merge external (cycle-level) abort with internal timeout.
        // If the external signal fires, propagate it into our controller so
        // the in-flight fetch is cancelled immediately.
        let onExternalAbort: (() => void) | undefined;
        if (externalSignal) {
            if (externalSignal.aborted) {
                controller.abort(externalSignal.reason);
            } else {
                onExternalAbort = (): void => controller.abort(externalSignal.reason);
                externalSignal.addEventListener("abort", onExternalAbort, { once: true });
            }
        }

        try {
            const url = `${this.baseUrl}${path}`;
            const isPost = body !== null;

            const fetchOptions: RequestInit = {
                method: isPost ? "POST" : "GET",
                signal: controller.signal,
            };

            if (isPost) {
                fetchOptions.headers = { "Content-Type": "application/json" };
                fetchOptions.body = JSON.stringify(body);
            }

            let response: Response;
            try {
                response = await fetch(url, fetchOptions);
            } catch (error: unknown) {
                // Classify fetch-level errors
                if (
                    error instanceof DOMException ||
                    (error instanceof Error && error.name === "AbortError")
                ) {
                    throw new OllamaTimeoutError(
                        `OllamaClient: request to ${path} timed out after ${timeoutMs}ms`,
                    );
                }

                const msg =
                    error instanceof Error ? error.message : String(error);

                if (
                    msg.includes("ECONNREFUSED") ||
                    msg.includes("fetch failed") ||
                    msg.includes("connect")
                ) {
                    throw new OllamaConnectionError(
                        `OllamaClient: connection to ${url} failed — ${msg}`,
                    );
                }

                throw new OllamaConnectionError(
                    `OllamaClient: request to ${url} failed — ${msg}`,
                );
            }

            // HTTP error responses
            if (!response.ok) {
                let responseBody = "";
                try {
                    responseBody = await response.text();
                } catch {
                    /* ignore body read failures */
                }

                // Parse Ollama error message if available
                let errorMessage = `HTTP ${response.status}`;
                try {
                    const parsed = JSON.parse(responseBody) as {
                        error?: string;
                    };
                    if (parsed.error) {
                        errorMessage = parsed.error;
                    }
                } catch {
                    /* body is not JSON — use generic message */
                }

                throw new OllamaHttpError(
                    response.status,
                    responseBody,
                    `OllamaClient: ${path} returned ${response.status} — ${errorMessage}`,
                );
            }

            // Parse JSON response
            let text: string;
            try {
                text = await response.text();
            } catch (error: unknown) {
                throw new OllamaParseError(
                    `OllamaClient: failed to read response body from ${path}`,
                );
            }

            try {
                return JSON.parse(text) as T;
            } catch {
                throw new OllamaParseError(
                    `OllamaClient: invalid JSON response from ${path}: ${text.slice(0, 200)}`,
                );
            }
        } finally {
            clearTimeout(timer);
            if (onExternalAbort && externalSignal) {
                externalSignal.removeEventListener("abort", onExternalAbort);
            }
        }
    }

    // ── Private: TB-3 Enforcement ─────────────────────────────

    /**
     * TB-3: Validate base_url against network_mode (SI-02, trust-boundaries §7.1).
     *
     * In "local_only" or "paranoid" mode, base_url MUST resolve to localhost.
     * Allowed hostnames: 127.0.0.1, localhost, ::1, 0.0.0.0
     *
     * In "hybrid" mode: no restriction (operator's responsibility).
     *
     * @throws {Error} SI-02 violation if non-localhost in restricted mode
     */
    private validateBaseUrl(baseUrl: string, networkMode: string): void {
        if (networkMode === "local_only" || networkMode === "paranoid") {
            const url = new URL(baseUrl);
            // new URL() wraps IPv6 addresses in brackets: "[::1]" → strip them
            const hostname = url.hostname.replace(/^\[|\]$/g, "");

            // If OLLAMA_URL env override is set, trust it — Docker service names
            // (e.g. "ollama") are local to the compose network, not external.
            const isEnvOverride = !!process.env.OLLAMA_URL;

            if (!LOCALHOST_HOSTS.has(hostname) && !isEnvOverride) {
                throw new Error(
                    `SI-02 violation: network_mode is "${networkMode}" but ollama.base_url ` +
                    `points to "${hostname}". Only localhost is allowed in ${networkMode} mode.`,
                );
            }
        }
        // "hybrid" mode: base_url is not restricted — operator's responsibility
    }
}
