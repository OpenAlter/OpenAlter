// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Copy non-TS assets that tsc doesn't touch into dist/.
 * Runs as part of build:backend so the compiled tree is self-contained
 * and the Docker image (which only ships dist/) has every file the
 * runtime resolves relative to its own compiled location.
 */

import { cp } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ASSETS: Array<{ from: string; to: string }> = [
    {
        from: path.join(ROOT, "src/onboarding/archetypes"),
        to: path.join(ROOT, "dist/onboarding/archetypes"),
    },
];

async function main(): Promise<void> {
    for (const { from, to } of ASSETS) {
        await cp(from, to, { recursive: true, force: true });
        console.log(`[copy-assets] ${path.relative(ROOT, from)} → ${path.relative(ROOT, to)}`);
    }
}

main().catch((err) => {
    console.error("[copy-assets] failed:", err);
    process.exit(1);
});
