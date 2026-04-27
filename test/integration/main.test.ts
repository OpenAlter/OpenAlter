// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 6 — CLI + Entry Point Tests (12 tests)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { parseCliArgs, printHelp, type CliOptions } from "../../src/cli.js";
import { generateToken } from "../../src/main.js";

// ═══════════════════════════════════════════════════════════════
// CLI Parser Tests (7 tests)
// ═══════════════════════════════════════════════════════════════

describe("CLI parser", () => {
    it("#1: parses --port", () => {
        const opts = parseCliArgs(["--port", "4000"]);
        expect(opts.port).toBe(4000);
    });

    it("#2: parses --host", () => {
        const opts = parseCliArgs(["--host", "0.0.0.0"]);
        expect(opts.host).toBe("0.0.0.0");
    });

    it("#3: parses --config-dir", () => {
        const opts = parseCliArgs(["--config-dir", "/etc/shell"]);
        expect(opts.configDir).toBe("/etc/shell");
    });

    it("#4: parses --trigger-once", () => {
        const opts = parseCliArgs(["--trigger-once"]);
        expect(opts.triggerOnce).toBe(true);
    });

    it("#5: parses --no-scheduler", () => {
        const opts = parseCliArgs(["--no-scheduler"]);
        expect(opts.noScheduler).toBe(true);
    });

    it("#6: parses --help", () => {
        const opts = parseCliArgs(["--help"]);
        expect(opts.help).toBe(true);
    });

    it("#7: parses combined args", () => {
        const opts = parseCliArgs([
            "--port", "5000",
            "--host", "0.0.0.0",
            "--config-dir", "/tmp/config",
            "--no-scheduler",
        ]);
        expect(opts.port).toBe(5000);
        expect(opts.host).toBe("0.0.0.0");
        expect(opts.configDir).toBe("/tmp/config");
        expect(opts.noScheduler).toBe(true);
        expect(opts.triggerOnce).toBe(false);
    });

    it("#8: defaults are correct when no args", () => {
        const opts = parseCliArgs([]);
        expect(opts.configDir).toBe("./config");
        expect(opts.port).toBeUndefined();
        expect(opts.host).toBeUndefined();
        expect(opts.triggerOnce).toBe(false);
        expect(opts.noScheduler).toBe(false);
        expect(opts.help).toBe(false);
    });

    it("#9: throws on unknown argument", () => {
        expect(() => parseCliArgs(["--unknown"])).toThrow("Unknown argument");
    });

    it("#10: throws on invalid port", () => {
        expect(() => parseCliArgs(["--port", "abc"])).toThrow("Invalid --port");
    });
});

// ═══════════════════════════════════════════════════════════════
// Token Generation Tests (2 tests)
// ═══════════════════════════════════════════════════════════════

describe("Token generation", () => {
    it("#11: generates 64-char hex token", () => {
        const token = generateToken();
        expect(token).toHaveLength(64);
        expect(/^[0-9a-f]+$/.test(token)).toBe(true);
    });

    it("#12: generates unique tokens", () => {
        const token1 = generateToken();
        const token2 = generateToken();
        expect(token1).not.toBe(token2);
    });
});

// ═══════════════════════════════════════════════════════════════
// printHelp (1 smoke test)
// ═══════════════════════════════════════════════════════════════

describe("printHelp", () => {
    it("#13: prints help text without throwing", () => {
        const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => { });
        printHelp();
        expect(consoleSpy).toHaveBeenCalled();
        consoleSpy.mockRestore();
    });
});

// ═══════════════════════════════════════════════════════════════
// startApp export check (1 test)
// ═══════════════════════════════════════════════════════════════

describe("startApp", () => {
    it("#14: exports startApp function", async () => {
        const mod = await import("../../src/main.js");
        expect(typeof mod.startApp).toBe("function");
    });
});
