// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — Stdin Adapter
 *
 * Reads JSON from stdin for one-shot pipe-based execution.
 * Auto-detects JSON array vs NDJSON format.
 *
 * @module scraper/stdin_adapter
 */

import type { ScraperAdapter, ScraperResult, HealthCheckResult } from "./adapter.js";
import { NormalizedPostSchema } from "../schemas/normalized_post.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";

export class StdinAdapter implements ScraperAdapter {
    readonly name = "stdin";
    private consumed = false;

    /**
     * Optional reader function for testability.
     * If not provided, reads from process.stdin.
     */
    constructor(private readonly readFn?: () => Promise<string>) { }

    async scrape(_options?: { signal?: AbortSignal }): Promise<ScraperResult> {
        const now = new Date().toISOString();

        if (this.consumed) {
            return {
                posts: [],
                metadata: { source: "stdin", scrapedAt: now, rawCount: 0, invalidCount: 0, validCount: 0 },
            };
        }

        const input = await this.readStdin();
        this.consumed = true;

        if (input.trim() === "") {
            return {
                posts: [],
                metadata: { source: "stdin", scrapedAt: now, rawCount: 0, invalidCount: 0, validCount: 0 },
            };
        }

        // Auto-detect format: JSON array vs NDJSON
        let entries: unknown[];
        if (input.trimStart().startsWith("[")) {
            // JSON array
            const parsed: unknown = JSON.parse(input);
            if (!Array.isArray(parsed)) {
                throw new Error("stdin input starts with [ but is not a JSON array");
            }
            entries = parsed;
        } else {
            // NDJSON (line-by-line)
            entries = input
                .split("\n")
                .filter((line) => line.trim() !== "")
                .map((line) => JSON.parse(line) as unknown);
        }

        const posts: NormalizedPost[] = [];
        let invalidCount = 0;

        for (const entry of entries) {
            const result = NormalizedPostSchema.safeParse(entry);
            if (result.success) {
                posts.push(result.data);
            } else {
                invalidCount++;
            }
        }

        return {
            posts,
            metadata: {
                source: "stdin",
                scrapedAt: now,
                rawCount: entries.length,
                invalidCount,
                validCount: posts.length,
            },
        };
    }

    async healthCheck(): Promise<HealthCheckResult> {
        if (this.consumed) {
            return { ok: false, message: "stdin already consumed" };
        }
        return { ok: true, message: "Ready to read from stdin" };
    }

    private async readStdin(): Promise<string> {
        if (this.readFn) {
            return this.readFn();
        }

        return new Promise((resolve, reject) => {
            // If stdin is a TTY (not piped), resolve immediately with empty
            if (process.stdin.isTTY) {
                resolve("");
                return;
            }

            const chunks: Buffer[] = [];
            process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
            process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
            process.stdin.on("error", reject);
        });
    }
}
