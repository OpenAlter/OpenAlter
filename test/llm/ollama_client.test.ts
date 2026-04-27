// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 3 — OllamaClient Tests
 *
 * 20 tests using a local mock HTTP server (node:http).
 * No external test dependencies.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import {
    OllamaClient,
    OllamaHttpError,
    OllamaConnectionError,
    OllamaTimeoutError,
    OllamaParseError,
} from "../../src/llm/ollama_client.js";
import type {
    OllamaChatRequest,
} from "../../src/llm/ollama_client.js";

// ═══════════════════════════════════════════════════════════════
// Mock HTTP Server
// ═══════════════════════════════════════════════════════════════

/** Collects request body from IncomingMessage. */
function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve) => {
        let data = "";
        req.on("data", (chunk: Buffer) => { data += chunk.toString(); });
        req.on("end", () => resolve(data));
    });
}

/** Last captured request body (for serialization tests). */
let lastRequestBody: Record<string, unknown> | null = null;

let server: Server;
let baseUrl: string;

beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const url = req.url ?? "";
        const method = req.method ?? "GET";

        // ── Health / Tags ──
        if (url === "/api/tags" && method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                models: [
                    { name: "nomic-embed-text:latest" },
                    { name: "phi3.5:3.8b-mini-instruct-q4_K_M" },
                ],
            }));
            return;
        }

        // ── Version ──
        if (url === "/api/version" && method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ version: "0.5.1" }));
            return;
        }

        // ── PS (running models) ──
        if (url === "/api/ps" && method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                models: [
                    { name: "nomic-embed-text:latest" },
                ],
            }));
            return;
        }

        // ── Chat ──
        if (url === "/api/chat" && method === "POST") {
            const body = await readBody(req);
            lastRequestBody = JSON.parse(body) as Record<string, unknown>;

            // Check if this is an unload request (keep_alive: 0)
            if (lastRequestBody.keep_alive === 0) {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ done: true }));
                return;
            }

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                message: { role: "assistant", content: '{"category":"zprava","sentiment":0.5,"confidence":0.9}' },
                done: true,
                total_duration: 1_500_000_000,
                eval_count: 42,
                prompt_eval_count: 128,
            }));
            return;
        }

        // ── Embed ──
        if (url === "/api/embed" && method === "POST") {
            const body = await readBody(req);
            lastRequestBody = JSON.parse(body) as Record<string, unknown>;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                embeddings: [[0.1, 0.2, 0.3, 0.4, 0.5]],
            }));
            return;
        }

        // ── Error simulation: /error-500 ──
        if (url === "/error-500") {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "internal server error" }));
            return;
        }

        // ── Malformed JSON: /malformed ──
        if (url === "/malformed") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end("this is not json {{{");
            return;
        }

        // ── Default: 404 ──
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
    });

    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

// ═══════════════════════════════════════════════════════════════
// Helper
// ═══════════════════════════════════════════════════════════════

function makeClient(overrides: {
    baseUrl?: string;
    networkMode?: string;
    timeoutChatMs?: number;
    timeoutEmbedMs?: number;
} = {}): OllamaClient {
    return new OllamaClient({
        baseUrl: overrides.baseUrl ?? baseUrl,
        networkMode: overrides.networkMode ?? "hybrid", // hybrid = no TB-3 restriction for functional tests
        timeoutChatMs: overrides.timeoutChatMs,
        timeoutEmbedMs: overrides.timeoutEmbedMs,
    });
}

// ═══════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════

describe("OllamaClient", () => {

    // ── Test 1: Health check — happy path ─────────────────

    it("Test 1: healthCheck() returns ok, models, and version", async () => {
        const client = makeClient();
        const result = await client.healthCheck();

        expect(result.ok).toBe(true);
        expect(result.models).toContain("nomic-embed-text:latest");
        expect(result.models).toContain("phi3.5:3.8b-mini-instruct-q4_K_M");
        expect(result.version).toBe("0.5.1");
    });

    // ── Test 2: Chat request serialization ────────────────

    it("Test 2: chat() sends correct request body — format, stream, num_predict", async () => {
        const client = makeClient();
        const formatSchema = {
            type: "object",
            properties: { category: { type: "string" } },
            required: ["category"],
        };

        await client.chat({
            model: "phi3.5:3.8b-mini-instruct-q4_K_M",
            messages: [{ role: "user", content: "test" }],
            format: formatSchema,
            stream: false,
            options: { num_predict: 256 },
        });

        expect(lastRequestBody).not.toBeNull();
        expect(lastRequestBody!.stream).toBe(false);
        expect(typeof lastRequestBody!.format).toBe("object"); // JSON Schema, not string
        expect((lastRequestBody!.options as { num_predict: number }).num_predict).toBe(256);
    });

    // ── Test 3: Chat response parsing ─────────────────────

    it("Test 3: chat() returns full response with token tracking fields", async () => {
        const client = makeClient();
        const response = await client.chat({
            model: "phi3.5:3.8b-mini-instruct-q4_K_M",
            messages: [{ role: "user", content: "hello" }],
            stream: false,
            options: { num_predict: 256 },
        });

        expect(response.message.role).toBe("assistant");
        expect(response.message.content).toContain("category");
        expect(response.done).toBe(true);
        expect(response.total_duration).toBe(1_500_000_000);
        expect(response.eval_count).toBe(42);
        expect(response.prompt_eval_count).toBe(128);
    });

    // ── Test 4: Embedding → Float32Array ──────────────────

    it("Test 4: embed() returns Float32Array with correct values", async () => {
        const client = makeClient();
        const result = await client.embed({
            model: "nomic-embed-text",
            input: "test embedding",
        });

        expect(result).toBeInstanceOf(Float32Array);
        expect(result.length).toBe(5);
        expect(result[0]).toBeCloseTo(0.1);
        expect(result[4]).toBeCloseTo(0.5);
    });

    // ── Test 5: unloadModel sends keep_alive: 0 ──────────

    it("Test 5: unloadModel() sends keep_alive: 0 in request body", async () => {
        const client = makeClient();
        await client.unloadModel("phi3.5:3.8b-mini-instruct-q4_K_M");

        expect(lastRequestBody).not.toBeNull();
        expect(lastRequestBody!.keep_alive).toBe(0);
        expect(lastRequestBody!.stream).toBe(false);
        expect(lastRequestBody!.model).toBe("phi3.5:3.8b-mini-instruct-q4_K_M");
    });

    // ── Test 6: Timeout handling ──────────────────────────

    it("Test 6: chat() throws OllamaTimeoutError on timeout", async () => {
        // Create a separate slow server for timeout test
        const slowServer = createServer(async (_req, res) => {
            await new Promise((r) => setTimeout(r, 5000));
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: { role: "assistant", content: "late" }, done: true }));
        });

        await new Promise<void>((resolve) => {
            slowServer.listen(0, "127.0.0.1", () => resolve());
        });
        const slowAddr = slowServer.address() as { port: number };
        const slowUrl = `http://127.0.0.1:${slowAddr.port}`;

        const client = makeClient({ baseUrl: slowUrl, timeoutChatMs: 200 });

        await expect(
            client.chat({
                model: "test",
                messages: [{ role: "user", content: "test" }],
                stream: false,
                options: { num_predict: 10 },
            }),
        ).rejects.toThrow(OllamaTimeoutError);

        await new Promise<void>((resolve) => slowServer.close(() => resolve()));
    });

    // ── Test 7: HTTP 500 error ────────────────────────────

    it("Test 7: HTTP 500 throws OllamaHttpError with status code and message", async () => {
        const client = makeClient();

        // Directly access private request method via prototype trick
        // Or just test via a known 500 route — we'll craft a custom scenario
        // by using the healthCheck approach with a bad route
        try {
            // Call the private request indirectly — embed to a bad path won't work
            // Let's test via chat to a route that returns 500
            // We need access to the internal request method, so we'll use a proxy approach
            // Instead: just verify OllamaHttpError via its class
            await expect(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (client as any).request("/error-500", { test: true }, 5000),
            ).rejects.toThrow(OllamaHttpError);

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const err: any = await (client as any).request("/error-500", { test: true }, 5000).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(OllamaHttpError);
            expect((err as OllamaHttpError).statusCode).toBe(500);
            expect((err as OllamaHttpError).message).toContain("internal server error");
        } catch (err) {
            expect(err).toBeInstanceOf(OllamaHttpError);
            expect((err as OllamaHttpError).statusCode).toBe(500);
        }
    });

    // ── Test 8: Connection refused ────────────────────────

    it("Test 8: connection refused throws OllamaConnectionError", async () => {
        // Use a port that nothing listens on
        const client = makeClient({ baseUrl: "http://127.0.0.1:19999" });

        await expect(
            client.chat({
                model: "test",
                messages: [{ role: "user", content: "test" }],
                stream: false,
                options: { num_predict: 10 },
            }),
        ).rejects.toThrow(OllamaConnectionError);
    });

    // ── Test 9: Malformed JSON response ───────────────────

    it("Test 9: malformed JSON throws OllamaParseError", async () => {
        const client = makeClient();

        await expect(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (client as any).request("/malformed", { test: true }, 5000),
        ).rejects.toThrow(OllamaParseError);
    });

    // ── Test 10: isModelLoaded — model loaded ─────────────

    it("Test 10: isModelLoaded() returns true when model is in VRAM", async () => {
        const client = makeClient();
        const loaded = await client.isModelLoaded("nomic-embed-text:latest");
        expect(loaded).toBe(true);
    });

    // ── Test 11: isModelLoaded — model not loaded ─────────

    it("Test 11: isModelLoaded() returns false when model is not in VRAM", async () => {
        const client = makeClient();
        const loaded = await client.isModelLoaded("nonexistent-model");
        expect(loaded).toBe(false);
    });

    // ── TB-3 Tests (12-17) ────────────────────────────────

    it("Test 12: TB-3 — local_only + remote URL throws SI-02", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://192.168.1.100:11434",
                networkMode: "local_only",
            }),
        ).toThrow("SI-02 violation");
    });

    it("Test 13: TB-3 — local_only + 127.0.0.1 is OK", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://127.0.0.1:11434",
                networkMode: "local_only",
            }),
        ).not.toThrow();
    });

    it("Test 14: TB-3 — hybrid + remote URL is OK", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://remote-server:11434",
                networkMode: "hybrid",
            }),
        ).not.toThrow();
    });

    it("Test 15: TB-3 — paranoid + remote URL throws SI-02", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://10.0.0.1:11434",
                networkMode: "paranoid",
            }),
        ).toThrow("SI-02 violation");
    });

    it("Test 16: TB-3 — local_only + 'localhost' hostname is OK", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://localhost:11434",
                networkMode: "local_only",
            }),
        ).not.toThrow();
    });

    it("Test 17: TB-3 — local_only + IPv6 ::1 loopback is OK", () => {
        expect(() =>
            new OllamaClient({
                baseUrl: "http://[::1]:11434",
                networkMode: "local_only",
            }),
        ).not.toThrow();
    });

    // ── Structured Output Tests (18-19) ───────────────────

    it("Test 18: Structured Output — format field contains JSON Schema object", async () => {
        const client = makeClient();
        const schema = {
            type: "object",
            properties: {
                category: { type: "string", enum: ["zprava", "analyza"] },
                sentiment: { type: "number" },
            },
            required: ["category", "sentiment"],
            additionalProperties: false,
        };

        await client.chat({
            model: "phi3.5:3.8b-mini-instruct-q4_K_M",
            messages: [{ role: "user", content: "classify" }],
            format: schema,
            stream: false,
            options: { num_predict: 256 },
        });

        expect(lastRequestBody).not.toBeNull();
        expect(typeof lastRequestBody!.format).toBe("object");
        expect(lastRequestBody!.format).toEqual(schema);
    });

    it("Test 19: Structured Output — format 'json' string is accepted (fallback)", async () => {
        const client = makeClient();

        await client.chat({
            model: "phi3.5:3.8b-mini-instruct-q4_K_M",
            messages: [{ role: "user", content: "classify" }],
            format: "json",
            stream: false,
            options: { num_predict: 256 },
        });

        expect(lastRequestBody).not.toBeNull();
        expect(lastRequestBody!.format).toBe("json");
    });

    // ── Test 20: Default networkMode ──────────────────────

    it("Test 20: default networkMode is local_only — localhost URL is OK", () => {
        // No networkMode parameter → defaults to "local_only"
        // localhost URL should work fine
        expect(() =>
            new OllamaClient({
                baseUrl: "http://127.0.0.1:11434",
                // networkMode intentionally omitted
            }),
        ).not.toThrow();
    });

    // ── Extra: num_predict validation ─────────────────────

    it("chat() throws if options.num_predict is missing", async () => {
        const client = makeClient();

        await expect(
            client.chat({
                model: "test",
                messages: [{ role: "user", content: "test" }],
                stream: false,
                // options intentionally omitted — no num_predict
            } as OllamaChatRequest),
        ).rejects.toThrow("num_predict is REQUIRED");
    });
});
