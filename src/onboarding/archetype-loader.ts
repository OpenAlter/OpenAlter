// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — Archetype loader.
 *
 * Reads every `*.yaml` in the archetype directory at startup, Zod-validates,
 * and caches in memory. Fails fast on corrupted YAML or duplicate id so the
 * process cannot boot into a state where the onboarding API returns malformed
 * archetypes to the dashboard.
 *
 * Archetypes are curated-by-team, shipped in the repo under
 * src/onboarding/archetypes/. Contributors add an archetype by dropping a
 * YAML file in that directory and opening a PR.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as yamlParse } from "yaml";

import { ArchetypeSchema, type Archetype } from "./schema.js";

const DEFAULT_ARCHETYPE_DIR = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "archetypes",
);

export class ArchetypeLoader {
    private archetypes: Archetype[] = [];
    private loaded = false;

    constructor(private readonly archetypeDir: string = DEFAULT_ARCHETYPE_DIR) {}

    async loadAll(): Promise<void> {
        let entries: string[];
        try {
            entries = await fs.readdir(this.archetypeDir);
        } catch (err) {
            throw new Error(
                `Archetype directory unreadable: ${this.archetypeDir}: ${err instanceof Error ? err.message : String(err)}`,
            );
        }

        const yamlFiles = entries
            .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
            .sort();

        if (yamlFiles.length === 0) {
            throw new Error(
                `No archetype files found in ${this.archetypeDir} (expected *.yaml)`,
            );
        }

        const seenIds = new Set<string>();
        const loaded: Archetype[] = [];

        for (const filename of yamlFiles) {
            const filepath = path.join(this.archetypeDir, filename);
            let raw: string;
            try {
                raw = await fs.readFile(filepath, "utf-8");
            } catch (err) {
                throw new Error(
                    `Failed to read archetype ${filename}: ${err instanceof Error ? err.message : String(err)}`,
                );
            }

            let parsed: unknown;
            try {
                parsed = yamlParse(raw);
            } catch (err) {
                throw new Error(
                    `YAML parse error in archetype ${filename}: ${err instanceof Error ? err.message : String(err)}`,
                );
            }

            const result = ArchetypeSchema.safeParse(parsed);
            if (!result.success) {
                throw new Error(
                    `Zod validation error in archetype ${filename}: ${result.error.message}`,
                );
            }

            if (seenIds.has(result.data.id)) {
                throw new Error(
                    `Duplicate archetype id "${result.data.id}" (file ${filename})`,
                );
            }
            seenIds.add(result.data.id);
            loaded.push(result.data);
        }

        loaded.sort((a, b) => a.id.localeCompare(b.id));
        this.archetypes = loaded;
        this.loaded = true;
    }

    list(): Archetype[] {
        if (!this.loaded) {
            throw new Error("ArchetypeLoader not initialized — call loadAll() first");
        }
        return structuredClone(this.archetypes);
    }

    getById(id: string): Archetype | null {
        if (!this.loaded) {
            throw new Error("ArchetypeLoader not initialized — call loadAll() first");
        }
        const hit = this.archetypes.find((a) => a.id === id);
        return hit ? structuredClone(hit) : null;
    }
}
