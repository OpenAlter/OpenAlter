// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — File Adapter
 *
 * Reads NDJSON files from incoming_dir, validates each line via
 * NormalizedPostSchema.safeParse(), moves processed files to processed_dir.
 *
 * TB-S3-M1-1: NDJSON is untrusted input — every line validated via Zod.
 * TB-S3-M1-2: FileAdapter does NOT sanitize — pipeline handles that.
 *
 * @module scraper/file_adapter
 */

import {
    readdirSync,
    readFileSync,
    renameSync,
    copyFileSync,
    unlinkSync,
    mkdirSync,
    accessSync,
    existsSync,
    constants,
} from "node:fs";
import { join } from "node:path";
import type { ScraperAdapter, ScraperResult, HealthCheckResult } from "./adapter.js";
import { NormalizedPostSchema } from "../schemas/normalized_post.js";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { ScraperFileAdapterConfig } from "../config/schemas.js";

export class FileAdapter implements ScraperAdapter {
    readonly name = "file";

    constructor(private readonly config: ScraperFileAdapterConfig) { }

    async scrape(_options?: { signal?: AbortSignal }): Promise<ScraperResult> {
        const now = new Date().toISOString();

        // Step 1: List .ndjson files, sorted ascending (FIFO)
        const allFiles = readdirSync(this.config.incoming_dir);
        const ndjsonFiles = allFiles
            .filter((f) => f.endsWith(".ndjson"))
            .filter((f) => !f.includes("/") && !f.includes("\\")) // TB: skip suspicious filenames
            .sort();

        if (ndjsonFiles.length === 0) {
            return {
                posts: [],
                metadata: {
                    source: `file:${this.config.incoming_dir}`,
                    scrapedAt: now,
                    rawCount: 0,
                    invalidCount: 0,
                    validCount: 0,
                },
            };
        }

        // Step 2: Process the OLDEST file (first in sorted list)
        const fileName = ndjsonFiles[0];
        const filePath = join(this.config.incoming_dir, fileName);
        const content = readFileSync(filePath, "utf-8");

        // Step 3: Parse NDJSON (line-by-line)
        const lines = content.split("\n").filter((line) => line.trim() !== "");
        const posts: NormalizedPost[] = [];
        let invalidCount = 0;

        for (const [index, rawLine] of lines.entries()) {
            // Strip BOM from first line
            const line = index === 0 ? rawLine.replace(/^\uFEFF/, "") : rawLine;
            try {
                const raw: unknown = JSON.parse(line);
                const result = NormalizedPostSchema.safeParse(raw);
                if (result.success) {
                    posts.push(result.data);
                } else {
                    invalidCount++;
                }
            } catch {
                invalidCount++;
            }
        }

        // Step 4: Move processed file to processed_dir
        mkdirSync(this.config.processed_dir, { recursive: true });
        const destPath = join(this.config.processed_dir, fileName);
        try {
            renameSync(filePath, destPath);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "EXDEV") {
                // Cross-device fallback: copy + delete
                copyFileSync(filePath, destPath);
                unlinkSync(filePath);
            } else {
                throw e;
            }
        }

        // Step 5: Return result
        return {
            posts,
            metadata: {
                source: `file:${filePath}`,
                scrapedAt: now,
                rawCount: lines.length,
                invalidCount,
                validCount: posts.length,
            },
        };
    }

    async healthCheck(): Promise<HealthCheckResult> {
        try {
            // 1. Verify incoming_dir exists and is readable
            accessSync(this.config.incoming_dir, constants.R_OK);

            // 2. Ensure processed_dir exists (create if needed)
            if (!existsSync(this.config.processed_dir)) {
                mkdirSync(this.config.processed_dir, { recursive: true });
            }
            accessSync(this.config.processed_dir, constants.W_OK);

            // 3. Count pending files
            const pending = readdirSync(this.config.incoming_dir).filter((f) =>
                f.endsWith(".ndjson"),
            ).length;

            return { ok: true, message: `Ready. ${pending} file(s) pending.` };
        } catch (e) {
            return {
                ok: false,
                message: `Directory access error: ${(e as Error).message}`,
            };
        }
    }
}
