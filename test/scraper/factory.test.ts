// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — Factory Tests
 * 3 factory tests + 3 healthCheck tests mapped to spec numbers.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createAdapter, FileAdapter, StdinAdapter } from "../../src/scraper/index.js";

// ── Tests ─────────────────────────────────────────────────────

describe("createAdapter factory", () => {
    let tmpDir: string;
    let incomingDir: string;
    let processedDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shell-factory-test-"));
        incomingDir = path.join(tmpDir, "incoming");
        processedDir = path.join(tmpDir, "processed");
        fs.mkdirSync(incomingDir, { recursive: true });
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // ── Test 22: Create file adapter ──────────────────────

    it("Test #22: adapter='file' → FileAdapter instance, name='file'", () => {
        const adapter = createAdapter({
            scheduler: { adapter: "file" },
            scraper: {
                file_adapter: {
                    incoming_dir: incomingDir,
                    processed_dir: processedDir,
                    watch: false,
                },
            },
        });

        expect(adapter).toBeInstanceOf(FileAdapter);
        expect(adapter.name).toBe("file");
    });

    // ── Test 23: Create stdin adapter ─────────────────────

    it("Test #23: adapter='stdin' → StdinAdapter instance, name='stdin'", () => {
        const adapter = createAdapter({
            scheduler: { adapter: "stdin" },
            scraper: {
                file_adapter: {
                    incoming_dir: incomingDir,
                    processed_dir: processedDir,
                    watch: false,
                },
            },
        });

        expect(adapter).toBeInstanceOf(StdinAdapter);
        expect(adapter.name).toBe("stdin");
    });

    // ── Test 24: Unknown adapter ──────────────────────────

    it("Test #24: unknown adapter → throws", () => {
        expect(() =>
            createAdapter({
                scheduler: { adapter: "twitter" as "file" },
                scraper: {
                    file_adapter: {
                        incoming_dir: incomingDir,
                        processed_dir: processedDir,
                        watch: false,
                    },
                },
            }),
        ).toThrow(/Unknown adapter/);
    });
});
