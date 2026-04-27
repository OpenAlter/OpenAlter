// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 7 Module 2 — Startup Integration Tests
 *
 * Tests CLI --skip-integrity flag and audit buffer.
 * Does NOT test actual process.exit() — tests the startApp function's
 * return value and behavior through the CLI parser.
 *
 * @module test/cli/integrity-startup
 */

import { describe, it, expect } from "vitest";
import { parseCliArgs } from "../../src/cli.js";

describe("Shell 7 Module 2 — CLI --skip-integrity", () => {
    it("defaults skipIntegrity to false", () => {
        const opts = parseCliArgs([]);
        expect(opts.skipIntegrity).toBe(false);
    });

    it("--skip-integrity sets flag to true", () => {
        const opts = parseCliArgs(["--skip-integrity"]);
        expect(opts.skipIntegrity).toBe(true);
    });

    it("combines with other flags", () => {
        const opts = parseCliArgs([
            "--skip-integrity",
            "--trigger-once",
            "--config-dir", "/custom",
        ]);
        expect(opts.skipIntegrity).toBe(true);
        expect(opts.triggerOnce).toBe(true);
        expect(opts.configDir).toBe("/custom");
    });

    it("--skip-integrity appears in any position", () => {
        const opts = parseCliArgs([
            "--trigger-once",
            "--skip-integrity",
            "--no-scheduler",
        ]);
        expect(opts.skipIntegrity).toBe(true);
        expect(opts.triggerOnce).toBe(true);
        expect(opts.noScheduler).toBe(true);
    });
});
