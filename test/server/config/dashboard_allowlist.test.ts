// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Dashboard allowlist — guarantees that no auth- or binding-sensitive path
 * leaks into dashboard-writable scope and that every listed path resolves
 * to a real leaf in the operator Zod schema (drift check).
 */

import { describe, it, expect } from "vitest";
import {
    DASHBOARD_WRITABLE_PATHS,
    isWritablePath,
    getAllowlistEntry,
    groupBySection,
} from "../../../src/server/config/dashboard_allowlist.js";
import { OperatorConfigSchema, FiltersConfigSchema } from "../../../src/config/schemas.js";

// Resolve the effective object schema whether we have a ZodObject directly
// or a schema wrapped in `.superRefine()` / `.default()` / similar.
function getObjectSchema(schema: unknown): unknown {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let s: any = schema;
    while (s && typeof s === "object") {
        if (s._def?.typeName === "ZodObject") return s;
        if (s._def?.schema) { s = s._def.schema; continue; }
        if (s._def?.innerType) { s = s._def.innerType; continue; }
        return null;
    }
    return null;
}

function resolveDotPath(rootSchema: unknown, dotPath: string): unknown | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cur: any = getObjectSchema(rootSchema);
    if (!cur) return null;
    for (const seg of dotPath.split(".")) {
        const shape = cur.shape;
        if (!shape || !(seg in shape)) return null;
        const nextObj = getObjectSchema(shape[seg]);
        if (nextObj) {
            cur = nextObj;
        } else {
            // Leaf (primitive) — only valid if this is the last segment.
            return shape[seg];
        }
    }
    // If we land on a ZodObject, this path isn't a leaf.
    return null;
}

const DENYLISTED_PATHS = [
    "server.api_token",
    "server.host",
    "server.port",
    "server.cors_origins",
    "security.network_mode",
    "security.allowed_endpoints",
    "storage.db_path",
    "models.l2",
    "models.l3",
    "models.l3_validator",
    "models.embedding",
    "dashboard.bind_address",
    "dashboard.port",
    "docker.scraper_image",
    "docker.scraper_network",
    "docker.container_name_prefix",
    "docker.session_timeout_ms",
    "scraper.file_adapter.incoming_dir",
    "scraper.file_adapter.processed_dir",
    "scraper.file_adapter.watch",
    "scheduler.adapter",
    "mobile.bcrypt_rounds",
    "mobile.token_cache_ttl_sec",
    "identity.values",
];

describe("dashboard_allowlist", () => {
    it("isWritablePath returns false for every denylisted path", () => {
        for (const p of DENYLISTED_PATHS) {
            expect(isWritablePath(p), `expected "${p}" to be denied`).toBe(false);
        }
    });

    it("isWritablePath returns true for every entry path", () => {
        for (const entry of DASHBOARD_WRITABLE_PATHS) {
            expect(isWritablePath(entry.path)).toBe(true);
        }
    });

    it("getAllowlistEntry returns null for unknown paths", () => {
        expect(getAllowlistEntry("server.api_token")).toBeNull();
        expect(getAllowlistEntry("totally.made.up")).toBeNull();
    });

    it("every allowlist path resolves to a leaf in its declared schema", () => {
        for (const entry of DASHBOARD_WRITABLE_PATHS) {
            // filters.* paths live under FiltersConfigSchema; strip the prefix
            // before walking. Everything else is an OperatorConfig leaf.
            const isFilters = entry.path.startsWith("filters.");
            const schema = isFilters ? FiltersConfigSchema : OperatorConfigSchema;
            const relPath = isFilters ? entry.path.slice("filters.".length) : entry.path;
            const leaf = resolveDotPath(schema, relPath);
            expect(leaf, `"${entry.path}" did not resolve to a schema leaf`).not.toBeNull();
        }
    });

    it("hot-reloadable set matches the runtime re-read surface", () => {
        // mobile.rate_limit.refill_per_min: re-read per request in app.ts.
        // filters.*: re-read per pipeline cycle in main.ts runPipeline closure.
        const hotReload = DASHBOARD_WRITABLE_PATHS
            .filter((e) => !e.restartRequired)
            .map((e) => e.path)
            .sort();
        expect(hotReload).toEqual([
            "filters.layer1.allowed_languages",
            "filters.layer1.language_detection",
            "filters.layer1.muted_accounts",
            "filters.layer1.muted_keywords",
            "filters.layer3.relevance_threshold",
            "mobile.rate_limit.refill_per_min",
        ]);
    });

    it("groupBySection groups every entry into its declared section", () => {
        const grouped = groupBySection();
        const totalGrouped = Object.values(grouped).reduce((n, arr) => n + arr.length, 0);
        expect(totalGrouped).toBe(DASHBOARD_WRITABLE_PATHS.length);
        for (const section of Object.keys(grouped) as Array<keyof typeof grouped>) {
            for (const entry of grouped[section]) {
                expect(entry.section).toBe(section);
            }
        }
    });

    it("paths are unique", () => {
        const seen = new Set<string>();
        for (const e of DASHBOARD_WRITABLE_PATHS) {
            expect(seen.has(e.path), `duplicate path "${e.path}"`).toBe(false);
            seen.add(e.path);
        }
    });
});
