// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — hot-reload regression guard.
 *
 * The runPipeline closure in src/main.ts must re-read filters/operator
 * config from the live ConfigManager on every invocation, so dashboard
 * edits to filters.yaml take effect on the next scheduled cycle without
 * a server restart. If someone regresses that closure to capture the
 * values at boot (the pre-Shell-16 behavior), every dashboard filter
 * edit silently no-ops until the next restart.
 *
 * This test is a static inspection rather than a behavioral integration
 * test — the runPipeline closure lives inside runMain() which bootstraps
 * the entire app (scheduler, scraper adapter, docker manager, ollama,
 * mobile bridge, HTTP server). Mocking that surface just to observe the
 * closure pattern is a lot of infrastructure for a test that reads one
 * source line. Grepping the source guarantees the invariant.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const mainTs = readFileSync(join(here, "..", "..", "src", "main.ts"), "utf8");

describe("runPipeline closure hot-reloads filter config", () => {
    it("closure calls configManager.getFiltersConfig() per invocation", () => {
        // Match the closure body up to its closing brace.
        const closureMatch = mainTs.match(
            /const runPipeline = async \([\s\S]*?\n {4}\};/,
        );
        expect(closureMatch, "runPipeline closure not found in main.ts").toBeTruthy();
        const body = closureMatch![0];
        expect(body, "runPipeline must re-read filters per cycle").toContain(
            "configManager.getFiltersConfig()",
        );
        expect(body, "runPipeline must re-read operator per cycle").toContain(
            "configManager.getOperatorConfig()",
        );
    });

    it("filtersConfig is not captured at boot (no `const filtersConfig =` outside the closure)", () => {
        // There must be no module-scope `filtersConfig` alias that the closure
        // could close over. This guards against someone re-introducing the
        // boot-time snapshot pattern.
        expect(
            mainTs.includes("const filtersConfig = configManager.getFiltersConfig()"),
            "filtersConfig must not be captured at boot",
        ).toBe(false);
    });
});
