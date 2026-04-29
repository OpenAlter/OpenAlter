// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";

import { ensureConfigScaffold } from "../../src/config/scaffold.js";
import {
    OperatorConfigSchema,
    FiltersConfigSchema,
    PlatformsConfigSchema,
} from "../../src/config/schemas.js";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "../../src/config/defaults.js";

describe("ensureConfigScaffold", () => {
    let configDir: string;

    beforeEach(async () => {
        configDir = path.join(tmpdir(), `openalter-scaffold-${randomUUID()}`);
    });

    afterEach(async () => {
        await fs.rm(configDir, { recursive: true, force: true });
    });

    it("creates all three configs in an empty directory and they are schema-valid", async () => {
        await fs.mkdir(configDir, { recursive: true });

        const created = await ensureConfigScaffold(configDir);

        expect(created.sort()).toEqual(
            ["operator.yaml", "filters.yaml", "platforms.yaml"].sort(),
        );

        const operator = yamlParse(
            await fs.readFile(path.join(configDir, "operator.yaml"), "utf-8"),
        );
        const filters = yamlParse(
            await fs.readFile(path.join(configDir, "filters.yaml"), "utf-8"),
        );
        const platforms = yamlParse(
            await fs.readFile(path.join(configDir, "platforms.yaml"), "utf-8"),
        );

        expect(() => OperatorConfigSchema.parse(operator)).not.toThrow();
        expect(() => FiltersConfigSchema.parse(filters)).not.toThrow();
        expect(() => PlatformsConfigSchema.parse(platforms)).not.toThrow();

        // First-run trigger for the wizard: completed_at must be null.
        expect(operator.onboarding.completed_at).toBeNull();
    });

    it("scaffolded operator.yaml uses 'docker' as the scheduler adapter", async () => {
        await fs.mkdir(configDir, { recursive: true });
        await ensureConfigScaffold(configDir);

        const operator = yamlParse(
            await fs.readFile(path.join(configDir, "operator.yaml"), "utf-8"),
        );

        // Public docker-compose flow is the only supported install path for v0.4.1;
        // a regression to "file" would silently no-op for every fresh public install.
        expect(operator.scheduler.adapter).toBe("docker");
    });

    it("scaffolded operator.yaml docker.scraper_network matches the network setup:docker creates", async () => {
        await fs.mkdir(configDir, { recursive: true });
        await ensureConfigScaffold(configDir);

        const operator = yamlParse(
            await fs.readFile(path.join(configDir, "operator.yaml"), "utf-8"),
        );

        // setup:docker creates "openalter-scraper-net"; any other value here causes
        // every spawned scraper container to exit 125 (no such network).
        expect(operator.docker.scraper_network).toBe("openalter-scraper-net");
    });

    it("leaves an existing operator.yaml untouched and only creates the missing two", async () => {
        await fs.mkdir(configDir, { recursive: true });
        const operatorPath = path.join(configDir, "operator.yaml");
        const customBody = "# user-edited operator\n" + yamlStringify(DEFAULT_OPERATOR_CONFIG);
        await fs.writeFile(operatorPath, customBody, "utf-8");

        const created = await ensureConfigScaffold(configDir);

        expect(created.sort()).toEqual(["filters.yaml", "platforms.yaml"].sort());
        expect(await fs.readFile(operatorPath, "utf-8")).toBe(customBody);
    });

    it("returns an empty list and writes nothing when all three files already exist", async () => {
        await fs.mkdir(configDir, { recursive: true });
        await fs.writeFile(
            path.join(configDir, "operator.yaml"),
            yamlStringify(DEFAULT_OPERATOR_CONFIG),
            "utf-8",
        );
        await fs.writeFile(
            path.join(configDir, "filters.yaml"),
            yamlStringify(DEFAULT_FILTERS_CONFIG),
            "utf-8",
        );
        await fs.writeFile(
            path.join(configDir, "platforms.yaml"),
            yamlStringify(DEFAULT_PLATFORMS_CONFIG),
            "utf-8",
        );

        const beforeMtimes = await Promise.all(
            ["operator.yaml", "filters.yaml", "platforms.yaml"].map(async (name) => {
                const stat = await fs.stat(path.join(configDir, name));
                return [name, stat.mtimeMs] as const;
            }),
        );

        const created = await ensureConfigScaffold(configDir);

        expect(created).toEqual([]);

        for (const [name, mtimeMs] of beforeMtimes) {
            const stat = await fs.stat(path.join(configDir, name));
            expect(stat.mtimeMs).toBe(mtimeMs);
        }
    });

    it("creates the configDir itself when it doesn't exist", async () => {
        expect(existsSync(configDir)).toBe(false);

        const created = await ensureConfigScaffold(configDir);

        expect(existsSync(configDir)).toBe(true);
        expect(created.sort()).toEqual(
            ["operator.yaml", "filters.yaml", "platforms.yaml"].sort(),
        );
    });
});
