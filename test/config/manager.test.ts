// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { stringify as yamlStringify, parse as yamlParse } from "yaml";

import { ConfigManager } from "../../src/config/manager.js";
import {
    ConfigValidationError,
    ConfigLockTimeoutError,
} from "../../src/config/errors.js";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "../../src/config/defaults.js";
import type { FiltersConfig, OperatorConfig } from "../../src/config/schemas.js";

// ---------------------------------------------------------------------------
// Test setup helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

async function createTestConfigDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-config-"));
    const historyDir = path.join(dir, "history");
    await fs.mkdir(historyDir);

    await fs.writeFile(
        path.join(dir, "operator.yaml"),
        yamlStringify(DEFAULT_OPERATOR_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "filters.yaml"),
        yamlStringify(DEFAULT_FILTERS_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "platforms.yaml"),
        yamlStringify(DEFAULT_PLATFORMS_CONFIG),
    );

    return dir;
}

beforeEach(async () => {
    tmpDir = await createTestConfigDir();
});

afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
});

// ============================================================================
// Startup validation (§5.4)
// ============================================================================
describe("ConfigManager — loadAll() startup validation", () => {
    it("loads all three valid config files successfully", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        expect(mgr.getOperatorConfig()).toEqual(DEFAULT_OPERATOR_CONFIG);
        expect(mgr.getFiltersConfig()).toEqual(DEFAULT_FILTERS_CONFIG);
        expect(mgr.getPlatformsConfig()).toEqual(DEFAULT_PLATFORMS_CONFIG);
    });

    it("throws ConfigValidationError on missing operator.yaml", async () => {
        await fs.unlink(path.join(tmpDir, "operator.yaml"));
        const mgr = new ConfigManager(tmpDir);

        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
        await expect(mgr.loadAll()).rejects.toThrow(/operator\.yaml/);
    });

    it("throws ConfigValidationError on missing filters.yaml", async () => {
        await fs.unlink(path.join(tmpDir, "filters.yaml"));
        const mgr = new ConfigManager(tmpDir);

        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
    });

    it("throws ConfigValidationError on invalid YAML syntax", async () => {
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            "{{{broken yaml [unterminated",
        );
        const mgr = new ConfigManager(tmpDir);

        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
        await expect(mgr.loadAll()).rejects.toThrow(/YAML parse error/);
    });

    it("throws ConfigValidationError on invalid schema", async () => {
        const invalid = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: { network_mode: "invalid_mode", allowed_endpoints: [] },
        };
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify(invalid),
        );
        const mgr = new ConfigManager(tmpDir);

        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
        await expect(mgr.loadAll()).rejects.toThrow(/Validation error/);
    });

    it("throws on dashboard bind_address 0.0.0.0 (SI-06)", async () => {
        const invalid = {
            ...DEFAULT_OPERATOR_CONFIG,
            dashboard: { bind_address: "0.0.0.0", port: 3847 },
        };
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify(invalid),
        );
        const mgr = new ConfigManager(tmpDir);

        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
    });

    it("throws Error when get called without loadAll()", () => {
        const mgr = new ConfigManager(tmpDir);
        expect(() => mgr.getOperatorConfig()).toThrow(/not initialized/);
        expect(() => mgr.getFiltersConfig()).toThrow(/not initialized/);
        expect(() => mgr.getPlatformsConfig()).toThrow(/not initialized/);
    });
});

// ============================================================================
// Atomic write (§5.1)
// ============================================================================
describe("ConfigManager — update() atomic write", () => {
    it("successfully updates filters config", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const result = await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: {
                    ...fc.layer1,
                    muted_accounts: ["spammer1"],
                },
            };
        });

        expect(result.success).toBe(true);

        // Verify disk
        const raw = await fs.readFile(path.join(tmpDir, "filters.yaml"), "utf-8");
        const parsed = yamlParse(raw) as FiltersConfig;
        expect(parsed.layer1.muted_accounts).toEqual(["spammer1"]);
    });

    it("rejects invalid config and does not change disk (SI-08)", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const result = await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer3: { ...fc.layer3, relevance_threshold: 5 },
            };
        });

        expect(result.success).toBe(false);

        // Disk unchanged
        const raw = await fs.readFile(path.join(tmpDir, "filters.yaml"), "utf-8");
        const parsed = yamlParse(raw) as FiltersConfig;
        expect(parsed.layer3.relevance_threshold).toBe(0.3);
    });

    it("disk content matches cache after successful update", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: {
                    ...fc.layer1,
                    muted_keywords: ["test_keyword"],
                },
            };
        });

        const cached = mgr.getFiltersConfig();
        const raw = await fs.readFile(path.join(tmpDir, "filters.yaml"), "utf-8");
        const parsed = yamlParse(raw);
        expect(parsed).toEqual(cached);
    });

    it("updates in-memory cache on success", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["new_account"] },
            };
        });

        expect(mgr.getFiltersConfig().layer1.muted_accounts).toEqual([
            "new_account",
        ]);
    });

    it("cache unchanged on failed update", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const before = mgr.getFiltersConfig();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer3: { ...fc.layer3, relevance_threshold: 99 },
            };
        });

        expect(mgr.getFiltersConfig()).toEqual(before);
    });

    it("no .tmp files left after update", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["x"] },
            };
        });

        const files = await fs.readdir(tmpDir);
        const tmpFiles = files.filter((f) => f.endsWith(".tmp"));
        expect(tmpFiles).toHaveLength(0);
    });

    it("passes deep copy to patch callback (no mutation)", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const originalBefore = mgr.getFiltersConfig();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            // Mutate the copy — should not affect cache
            fc.layer1.muted_accounts.push("mutated");
            // But return a proper new config
            return {
                ...fc,
                layer1: {
                    ...fc.layer1,
                    muted_keywords: ["added_keyword"],
                },
            };
        });

        // Original cached dedup should be unaffected by the push mutation
        // (the callback got a structuredClone)
        expect(originalBefore.layer1.muted_accounts).toEqual([]);
    });
});

// ============================================================================
// Versioning (§5.2)
// ============================================================================
describe("ConfigManager — versioning", () => {
    it("creates backup in history/ after update (SI-09)", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return { ...fc, layer1: { ...fc.layer1, muted_accounts: ["x"] } };
        });

        const historyFiles = await fs.readdir(path.join(tmpDir, "history"));
        const filterBackups = historyFiles.filter((f) =>
            f.startsWith("filters.yaml."),
        );
        expect(filterBackups.length).toBeGreaterThanOrEqual(1);
    });

    it("backup contains previous version, not the new one", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["new_value"] },
            };
        });

        const historyFiles = await fs.readdir(path.join(tmpDir, "history"));
        const backupFile = historyFiles.find((f) =>
            f.startsWith("filters.yaml."),
        )!;
        const backupContent = await fs.readFile(
            path.join(tmpDir, "history", backupFile),
            "utf-8",
        );
        const backupData = yamlParse(backupContent) as FiltersConfig;
        expect(backupData.layer1.muted_accounts).toEqual([]); // previous (default)
    });

    it("retention keeps max 20 backups", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        for (let i = 0; i < 25; i++) {
            await mgr.update("filters", (c) => {
                const fc = c as FiltersConfig;
                return {
                    ...fc,
                    layer1: {
                        ...fc.layer1,
                        muted_keywords: [`keyword_${i}`],
                    },
                };
            });
        }

        const historyFiles = await fs.readdir(path.join(tmpDir, "history"));
        const filterBackups = historyFiles.filter((f) =>
            f.startsWith("filters.yaml."),
        );
        expect(filterBackups.length).toBeLessThanOrEqual(20);
    });

    it("successful rollback restores previous config", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Do an update
        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["added_account"] },
            };
        });

        // Get the backup timestamp
        const history = await mgr.listHistory("filters");
        expect(history.length).toBeGreaterThanOrEqual(1);
        const oldTimestamp = history[0].timestamp;

        // Do another update
        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["second_update"] },
            };
        });

        expect(mgr.getFiltersConfig().layer1.muted_accounts).toEqual([
            "second_update",
        ]);

        // Rollback to the first backup (which contains the default)
        const result = await mgr.rollback("filters", oldTimestamp);
        expect(result.success).toBe(true);

        expect(mgr.getFiltersConfig().layer1.muted_accounts).toEqual([]);
    });

    it("rollback fails on non-existent timestamp", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const result = await mgr.rollback("filters", "non-existent-timestamp");
        expect(result.success).toBe(false);
    });

    it("rollback validates backup with Zod", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Manually create a corrupted backup
        const corruptedBackup = { layer1: { dedup_window_hours: -999 } };
        await fs.writeFile(
            path.join(tmpDir, "history", "filters.yaml.2026-01-01T00-00-00.000Z.bak"),
            yamlStringify(corruptedBackup),
        );

        const result = await mgr.rollback(
            "filters",
            "2026-01-01T00-00-00.000Z",
        );
        expect(result.success).toBe(false);
    });

    it("listHistory returns entries sorted newest first", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Create two updates to generate history
        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return { ...fc, layer1: { ...fc.layer1, muted_accounts: ["a"] } };
        });
        // Small delay for timestamp difference
        await new Promise((r) => setTimeout(r, 10));
        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return { ...fc, layer1: { ...fc.layer1, muted_accounts: ["b"] } };
        });

        const history = await mgr.listHistory("filters");
        expect(history.length).toBeGreaterThanOrEqual(2);
        // Newest first
        expect(history[0].timestamp >= history[1].timestamp).toBe(true);
    });
});

// ============================================================================
// Serialization / Write lock (§5.3)
// ============================================================================
describe("ConfigManager — serialization", () => {
    it("sequential writes — both succeed in FIFO order", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const p1 = mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: {
                    ...fc.layer1,
                    muted_keywords: [...fc.layer1.muted_keywords, "foo"],
                },
            };
        });

        const p2 = mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: {
                    ...fc.layer1,
                    muted_keywords: [...fc.layer1.muted_keywords, "bar"],
                },
            };
        });

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1.success).toBe(true);
        expect(r2.success).toBe(true);

        // Both keywords present — FIFO means p2 sees p1's result
        const final = mgr.getFiltersConfig();
        expect(final.layer1.muted_keywords).toContain("foo");
        expect(final.layer1.muted_keywords).toContain("bar");
    });

    it("ConfigLockTimeoutError is properly structured", () => {
        const err = new ConfigLockTimeoutError("test timeout");
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(ConfigLockTimeoutError);
        expect(err.name).toBe("ConfigLockTimeoutError");
        expect(err.message).toBe("test timeout");
    });
});

// ============================================================================
// Hot-reload (§5.5)
// ============================================================================
describe("ConfigManager — reload()", () => {
    it("reload without change — success, cache unchanged", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const before = mgr.getFiltersConfig();
        const result = await mgr.reload();
        expect(result.success).toBe(true);
        expect(mgr.getFiltersConfig()).toEqual(before);
    });

    it("reload picks up disk changes", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Modify filters.yaml on disk
        const modified = {
            ...DEFAULT_FILTERS_CONFIG,
            layer1: {
                ...DEFAULT_FILTERS_CONFIG.layer1,
                muted_accounts: ["disk_change"],
            },
        };
        await fs.writeFile(
            path.join(tmpDir, "filters.yaml"),
            yamlStringify(modified),
        );

        const result = await mgr.reload();
        expect(result.success).toBe(true);
        expect(mgr.getFiltersConfig().layer1.muted_accounts).toEqual([
            "disk_change",
        ]);
    });

    it("reload keeps previous cache on invalid file", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        const before = mgr.getOperatorConfig();

        // Write invalid config to disk
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify({ security: { network_mode: "invalid" } }),
        );

        const result = await mgr.reload();
        expect(result.success).toBe(false);
        expect(mgr.getOperatorConfig()).toEqual(before);
    });

    it("reload detects network_mode change and returns warning", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();
        expect(mgr.getOperatorConfig().security.network_mode).toBe("local_only");

        // Change to paranoid on disk
        const modified: OperatorConfig = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: {
                network_mode: "paranoid",
                allowed_endpoints: [],
            },
        };
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify(modified),
        );

        const result = await mgr.reload();
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.warnings).toContain(
                "network_mode change detected – restart required to apply.",
            );
        }
    });

    it("reload keeps startup network_mode in cache", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Change on disk
        const modified: OperatorConfig = {
            ...DEFAULT_OPERATOR_CONFIG,
            security: {
                network_mode: "paranoid",
                allowed_endpoints: [],
            },
        };
        await fs.writeFile(
            path.join(tmpDir, "operator.yaml"),
            yamlStringify(modified),
        );

        await mgr.reload();

        // Cache should still have startup mode (local_only)
        expect(mgr.getOperatorConfig().security.network_mode).toBe("local_only");
    });
});

// ============================================================================
// Edge cases
// ============================================================================
describe("ConfigManager — edge cases", () => {
    it("throws on non-existent configDir", async () => {
        const mgr = new ConfigManager("/nonexistent/path/12345");
        await expect(mgr.loadAll()).rejects.toThrow(ConfigValidationError);
    });

    it("creates history dir if missing on loadAll()", async () => {
        // Remove history dir
        await fs.rm(path.join(tmpDir, "history"), { recursive: true });

        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        // Should have been recreated
        const stat = await fs.stat(path.join(tmpDir, "history"));
        expect(stat.isDirectory()).toBe(true);
    });

    it("read-after-write consistency", async () => {
        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();

        await mgr.update("filters", (c) => {
            const fc = c as FiltersConfig;
            return {
                ...fc,
                layer1: { ...fc.layer1, muted_accounts: ["immediate_read"] },
            };
        });

        // Immediate read should return new data
        expect(mgr.getFiltersConfig().layer1.muted_accounts).toEqual([
            "immediate_read",
        ]);
    });

    it("empty platforms.yaml ({}) is valid", async () => {
        await fs.writeFile(
            path.join(tmpDir, "platforms.yaml"),
            yamlStringify({}),
        );

        const mgr = new ConfigManager(tmpDir);
        await mgr.loadAll();
        expect(mgr.getPlatformsConfig()).toEqual({});
    });
});
