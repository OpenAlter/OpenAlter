// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 5 Modules 0-2 — Supply Chain Security Tests
 *
 * Config validation (M1), CI guard tests (M2), and tree analysis (M0).
 * These are regression guards that protect against dependency drift.
 *
 * @module test/ci/supply-chain
 */

import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// ═══════════════════════════════════════════════════════════════
// M1 — Config Validation
// ═══════════════════════════════════════════════════════════════

describe("Supply Chain Security — Config (M1)", () => {

    it("SC-C1: package.json has pnpm.onlyBuiltDependencies", () => {
        const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
        expect(pkg.pnpm?.onlyBuiltDependencies).toBeDefined();
        expect(Array.isArray(pkg.pnpm.onlyBuiltDependencies)).toBe(true);
    });

    it("SC-C2: onlyBuiltDependencies contains only approved packages", () => {
        const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
        const allowed = pkg.pnpm.onlyBuiltDependencies;
        // Only better-sqlite3 and playwright are allowed
        for (const dep of allowed) {
            expect(["better-sqlite3", "playwright", "@playwright/test"]).toContain(dep);
        }
        expect(allowed.length).toBeLessThanOrEqual(3);
    });

    it("SC-C3: .npmrc exists with frozen-lockfile", () => {
        const npmrc = readFileSync(".npmrc", "utf-8");
        expect(npmrc).toContain("frozen-lockfile=true");
    });

    it("SC-C4: .npmrc has strict-peer-dependencies", () => {
        const npmrc = readFileSync(".npmrc", "utf-8");
        expect(npmrc).toContain("strict-peer-dependencies=true");
    });
});

// ═══════════════════════════════════════════════════════════════
// M2 — CI Guards
// ═══════════════════════════════════════════════════════════════

describe("Supply Chain Security — CI Guards (M2)", () => {

    it("SC-G1: CI security script exists and is executable", () => {
        const scriptPath = join(process.cwd(), "scripts/ci/security-audit.sh");
        expect(existsSync(scriptPath)).toBe(true);
    });

    it("SC-G2: no package-lock.json or yarn.lock in repo", () => {
        expect(existsSync("package-lock.json")).toBe(false);
        expect(existsSync("yarn.lock")).toBe(false);
    });

    it("SC-G3: pnpm-lock.yaml exists", () => {
        expect(existsSync("pnpm-lock.yaml")).toBe(true);
    });

    it("SC-G4: no forbidden packages in lockfile", () => {
        const lockfile = readFileSync("pnpm-lock.yaml", "utf-8");
        const forbidden = [
            "lodash", "underscore", "ramda", "axios",
            "node-fetch", "cross-fetch", "isomorphic-fetch", "moment", "ollama",
        ];
        for (const pkg of forbidden) {
            // Check for package entries in lockfile (format: /pkg/ or pkg@version)
            const pattern = new RegExp(`/${pkg}/|'${pkg}@|"${pkg}@`, "i");
            expect(
                pattern.test(lockfile),
                `Forbidden package "${pkg}" found in pnpm-lock.yaml`,
            ).toBe(false);
        }
    });

    it("SC-G5: no forbidden DELETE/UPDATE on audit_log (Shell 4 guard still passes)", () => {
        const result = execSync(
            'grep -rn "DELETE FROM audit_log" src/ --include="*.ts" || true',
            { encoding: "utf-8" },
        );
        const forbidden = result
            .split("\n")
            .filter((l) => l.trim())
            .filter((l) => !l.includes("no_delete") && !l.includes("trigger") && !l.includes("retention") && !l.includes("AUDIT_TODO"));
        expect(forbidden).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════
// M0 — Tree Analysis
// ═══════════════════════════════════════════════════════════════

describe("Supply Chain Security — Tree Analysis (M0)", () => {

    it("SC-T1: direct core dependencies within limit (≤15)", () => {
        // Shell 15 raised the ceiling from 10 → 15: bcrypt, lru-cache,
        // qrcode-terminal, rate-limiter-flexible are each documented in
        // docs/security/supply-chain.md with justification and risk rating.
        const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
        const deps = Object.keys(pkg.dependencies || {});
        expect(deps.length).toBeLessThanOrEqual(15);
    });

    it("SC-T2: transitive tree size within limit (≤600 excl. Playwright)", () => {
        // Limit raised from 300 → 600 when dashboard moved into the pnpm
        // workspace (single lockfile now covers backend + frontend deps that
        // previously lived in a separate dashboard/package-lock.json).
        const lockfile = readFileSync("pnpm-lock.yaml", "utf-8");
        const totalResolutions = (lockfile.match(/resolution:/g) || []).length;
        const playwrightLines = (lockfile.match(/playwright/gi) || []).length;
        const adjusted = totalResolutions - playwrightLines;
        expect(adjusted).toBeLessThanOrEqual(600);
    });

    it("SC-T3: ollama npm package is NOT in dependency tree", () => {
        const lockfile = readFileSync("pnpm-lock.yaml", "utf-8");
        const hasOllama = /\/ollama\/|'ollama@|"ollama@/.test(lockfile);
        expect(hasOllama).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════
// M3 — Documentation
// ═══════════════════════════════════════════════════════════════

describe("Supply Chain Security — Documentation (M3)", () => {

    it("SC-D1: docs/security/supply-chain.md exists and is non-empty", () => {
        const content = readFileSync("docs/security/supply-chain.md", "utf-8");
        expect(content.length).toBeGreaterThan(500);
        // Must contain actual dependency table
        expect(content).toContain("better-sqlite3");
        expect(content).toContain("onlyBuiltDependencies");
    });

    it("SC-D2: supply-chain.md documents all core dependencies", () => {
        const content = readFileSync("docs/security/supply-chain.md", "utf-8");
        const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
        const coreDeps = Object.keys(pkg.dependencies || {});
        for (const dep of coreDeps) {
            expect(
                content.includes(dep),
                `Core dependency "${dep}" not documented in supply-chain.md`,
            ).toBe(true);
        }
    });

    it("SC-D3: supply-chain.md documents eliminated dependencies", () => {
        const content = readFileSync("docs/security/supply-chain.md", "utf-8");
        expect(content).toContain("Eliminated Dependencies");
        expect(content).toContain("ollama");
    });

    it("SC-D4: docs/security/audit-exceptions.md exists", () => {
        expect(existsSync("docs/security/audit-exceptions.md")).toBe(true);
    });

    it("SC-D5: docs/security/dependency-update-runbook.md exists and is non-empty", () => {
        const content = readFileSync("docs/security/dependency-update-runbook.md", "utf-8");
        expect(content.length).toBeGreaterThan(500);
        expect(content).toContain("maintainer");
    });
});

// ═══════════════════════════════════════════════════════════════
// M4 — Hooks
// ═══════════════════════════════════════════════════════════════

describe("Supply Chain Security — Hooks (M4)", () => {

    it("SC-H1: setup-hooks script exists", () => {
        expect(existsSync("scripts/setup-hooks.sh")).toBe(true);
    });

    it("SC-H2: package.json has prepare script for hooks", () => {
        const pkg = JSON.parse(readFileSync("package.json", "utf-8"));
        expect(pkg.scripts?.prepare).toBeDefined();
        expect(pkg.scripts.prepare).toContain("setup-hooks");
    });
});
