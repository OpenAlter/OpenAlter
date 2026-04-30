// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * ArchetypeLoader unit tests.
 *
 * Covers:
 *   - Loads the 7 bundled archetypes from the real default directory
 *     (6 Path C categories + the Path A "blank" baseline)
 *   - Fails fast on corrupt YAML, on duplicate id, on missing directory
 *   - Empty directory throws (no silent success)
 *   - list() and getById() are defensive-copied — mutations don't leak back
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

import { ArchetypeLoader } from "../../src/onboarding/archetype-loader.js";

let tmpDir: string;

beforeEach(() => {
    tmpDir = join(tmpdir(), `archetypes-${randomUUID()}`);
    mkdirSync(tmpDir, { recursive: true });
});

afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
});

const VALID_YAML = (id: string, displayName = id): string => `
id: ${id}
display_name: ${displayName}
icon: "🔬"
description: A test archetype.
persona: A test persona.
topics: []
anti_preferences: []
preferred_sources: []
blocked_patterns: []
tone: mixed
`;

describe("ArchetypeLoader", () => {
    it("loads the 7 bundled archetypes from the default directory", async () => {
        const loader = new ArchetypeLoader();
        await loader.loadAll();
        const list = loader.list();
        expect(list).toHaveLength(7);
        const ids = list.map((a) => a.id);
        expect(ids).toEqual(ids.slice().sort());
        // Path A baseline + the 6 Path C categories
        expect(ids).toContain("blank");
        expect(ids).toContain("technology");
        expect(ids).toContain("science-research");
        expect(ids).toContain("history");
        expect(ids).toContain("health-medicine");
        expect(ids).toContain("quality-news");
        expect(ids).toContain("business-management");
    });

    it("throws on duplicate id across two files", async () => {
        writeFileSync(join(tmpDir, "a.yaml"), VALID_YAML("dup-id", "First"));
        writeFileSync(join(tmpDir, "b.yaml"), VALID_YAML("dup-id", "Second"));
        const loader = new ArchetypeLoader(tmpDir);
        await expect(loader.loadAll()).rejects.toThrow(/Duplicate archetype id/);
    });

    it("throws with filename in error on corrupt YAML", async () => {
        writeFileSync(join(tmpDir, "broken.yaml"), "id: tech\n  indent: bad: bad\n:\n");
        const loader = new ArchetypeLoader(tmpDir);
        await expect(loader.loadAll()).rejects.toThrow(/broken\.yaml/);
    });

    it("throws with filename in error on Zod violation", async () => {
        writeFileSync(join(tmpDir, "missing-id.yaml"), "display_name: X\n");
        const loader = new ArchetypeLoader(tmpDir);
        await expect(loader.loadAll()).rejects.toThrow(/missing-id\.yaml/);
    });

    it("throws on empty directory (no *.yaml)", async () => {
        const loader = new ArchetypeLoader(tmpDir);
        await expect(loader.loadAll()).rejects.toThrow(/No archetype files found/);
    });

    it("throws on missing directory", async () => {
        const missing = join(tmpDir, "nope");
        const loader = new ArchetypeLoader(missing);
        await expect(loader.loadAll()).rejects.toThrow(/unreadable/);
    });

    it("list() returns a defensive copy — mutations don't leak", async () => {
        writeFileSync(join(tmpDir, "a.yaml"), VALID_YAML("alpha"));
        const loader = new ArchetypeLoader(tmpDir);
        await loader.loadAll();
        const first = loader.list();
        first[0].display_name = "MUTATED";
        const second = loader.list();
        expect(second[0].display_name).not.toBe("MUTATED");
    });

    it("getById returns null for unknown id, copy for known", async () => {
        writeFileSync(join(tmpDir, "a.yaml"), VALID_YAML("alpha"));
        const loader = new ArchetypeLoader(tmpDir);
        await loader.loadAll();
        expect(loader.getById("nope")).toBeNull();
        const hit = loader.getById("alpha");
        expect(hit).not.toBeNull();
        expect(hit!.id).toBe("alpha");
    });

    it("list() and getById throw before loadAll()", () => {
        const loader = new ArchetypeLoader(tmpDir);
        expect(() => loader.list()).toThrow(/not initialized/);
        expect(() => loader.getById("x")).toThrow(/not initialized/);
    });
});
