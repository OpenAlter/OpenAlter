// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { z } from "zod";

import {
    OperatorConfigSchema,
    FiltersConfigSchema,
    PlatformsConfigSchema,
    type OperatorConfig,
    type FiltersConfig,
    type PlatformsConfig,
    type NetworkMode,
} from "./schemas.js";
import { ConfigValidationError, ConfigLockTimeoutError } from "./errors.js";
import type { AuditLogger } from "../storage/audit_logger.js";

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export type ConfigUpdateResult =
    | { success: true; warnings: string[] }
    | { success: false; error: string; zodErrors?: z.ZodError };

export type ConfigReloadResult =
    | { success: true; warnings: string[] }
    | { success: false; error: string };

// ---------------------------------------------------------------------------
// File name constants
// ---------------------------------------------------------------------------

type ConfigFile = "operator" | "filters" | "platforms";

const FILE_NAMES: Record<ConfigFile, string> = {
    operator: "operator.yaml",
    filters: "filters.yaml",
    platforms: "platforms.yaml",
};

const SCHEMAS: Record<ConfigFile, z.ZodType> = {
    operator: OperatorConfigSchema,
    filters: FiltersConfigSchema,
    platforms: PlatformsConfigSchema,
};

// ---------------------------------------------------------------------------
// ConfigManager
// ---------------------------------------------------------------------------

export class ConfigManager {
    private readonly configDir: string;
    private readonly historyDir: string;
    private readonly maxHistoryVersions = 20;
    private readonly lockTimeoutMs = 5000;
    private readonly audit: AuditLogger | null;

    // In-memory cache
    private operatorConfig: OperatorConfig | null = null;
    private filtersConfig: FiltersConfig | null = null;
    private platformsConfig: PlatformsConfig | null = null;

    // Startup network_mode snapshot (§5.5 hot-reload exclusion)
    private startupNetworkMode: NetworkMode | null = null;

    // Write lock — Promise queue for FIFO serialization
    private writeQueue: Promise<void> = Promise.resolve();

    // Shell 17 M1.5 — reload listeners. Fired synchronously after the
    // in-memory cache is updated by either update() or reload(). Used to
    // invalidate downstream caches (e.g. ValuesEngine compiled fragments)
    // that are otherwise only populated at startup.
    private reloadListeners: Array<
        (operator: OperatorConfig, filters: FiltersConfig, platforms: PlatformsConfig) => void
    > = [];

    constructor(configDir: string, audit?: AuditLogger) {
        this.configDir = configDir;
        this.historyDir = path.join(configDir, "history");
        this.audit = audit ?? null;
    }

    /**
     * Shell 17 M1.5 — register a callback invoked after every successful
     * cache update. Fires once per update() and once per reload(). One
     * listener's exception does not prevent siblings from running; the
     * error is logged to stderr.
     */
    onReload(
        listener: (
            operator: OperatorConfig,
            filters: FiltersConfig,
            platforms: PlatformsConfig,
        ) => void,
    ): void {
        this.reloadListeners.push(listener);
    }

    private fireReloadListeners(): void {
        if (this.reloadListeners.length === 0) return;
        if (
            this.operatorConfig === null ||
            this.filtersConfig === null ||
            this.platformsConfig === null
        ) {
            return;
        }
        const op = this.operatorConfig;
        const fi = this.filtersConfig;
        const pl = this.platformsConfig;
        for (const listener of this.reloadListeners) {
            try {
                listener(op, fi, pl);
            } catch (err) {
                console.error(
                    `[config] onReload listener threw: ${err instanceof Error ? err.message : String(err)}`,
                );
            }
        }
    }

    // -----------------------------------------------------------------------
    // loadAll() — Startup validation (§5.4)
    // -----------------------------------------------------------------------

    async loadAll(): Promise<void> {
        // Ensure configDir exists
        try {
            await fs.access(this.configDir);
        } catch {
            throw new ConfigValidationError(
                this.configDir,
                `Config directory not found: ${this.configDir}`,
            );
        }

        // Ensure historyDir exists (create if missing)
        await fs.mkdir(this.historyDir, { recursive: true });

        // Load and validate all three configs
        this.operatorConfig = await this.loadAndValidateFile(
            "operator",
            OperatorConfigSchema,
        ) as OperatorConfig;
        this.filtersConfig = await this.loadAndValidateFile(
            "filters",
            FiltersConfigSchema,
        ) as FiltersConfig;
        this.platformsConfig = await this.loadAndValidateFile(
            "platforms",
            PlatformsConfigSchema,
        ) as PlatformsConfig;

        // Snapshot startup network_mode
        this.startupNetworkMode = this.operatorConfig.security.network_mode;

        // Shell 15 M2: OLLAMA_URL env var override for Docker deployment
        if (process.env.OLLAMA_URL) {
            this.operatorConfig = {
                ...this.operatorConfig,
                ollama: {
                    ...this.operatorConfig.ollama,
                    base_url: process.env.OLLAMA_URL,
                },
            };
            console.log(`[config] OLLAMA_URL override: ${process.env.OLLAMA_URL}`);
        }
    }

    // -----------------------------------------------------------------------
    // get*Config() — synchronous cache reads
    // -----------------------------------------------------------------------

    getOperatorConfig(): OperatorConfig {
        if (this.operatorConfig === null) {
            throw new Error("ConfigManager not initialized — call loadAll() first");
        }
        return this.operatorConfig;
    }

    getFiltersConfig(): FiltersConfig {
        if (this.filtersConfig === null) {
            throw new Error("ConfigManager not initialized — call loadAll() first");
        }
        return this.filtersConfig;
    }

    getPlatformsConfig(): PlatformsConfig {
        if (this.platformsConfig === null) {
            throw new Error("ConfigManager not initialized — call loadAll() first");
        }
        return this.platformsConfig;
    }

    // -----------------------------------------------------------------------
    // update() — Atomic write (§5.1)
    // -----------------------------------------------------------------------

    async update(
        file: ConfigFile,
        patch: (
            current: OperatorConfig | FiltersConfig | PlatformsConfig,
        ) => OperatorConfig | FiltersConfig | PlatformsConfig,
    ): Promise<ConfigUpdateResult> {
        return this.withLock(async () => {
            const filename = FILE_NAMES[file];
            const filepath = path.join(this.configDir, filename);
            const schema = SCHEMAS[file];

            // Step 2: Read current config from disk (not cache — operator may have edited manually)
            let currentConfig: OperatorConfig | FiltersConfig | PlatformsConfig;
            try {
                currentConfig = await this.loadAndValidateFile(file, schema) as OperatorConfig | FiltersConfig | PlatformsConfig;
            } catch (err) {
                return {
                    success: false as const,
                    error: `Failed to read current config: ${err instanceof Error ? err.message : String(err)}`,
                };
            }

            // Step 3: Apply patch callback with deep copy
            let newConfig: OperatorConfig | FiltersConfig | PlatformsConfig;
            try {
                newConfig = patch(structuredClone(currentConfig));
            } catch (err) {
                return {
                    success: false as const,
                    error: `Patch callback error: ${err instanceof Error ? err.message : String(err)}`,
                };
            }

            // Step 4: Validate ENTIRE resulting config
            const parseResult = schema.safeParse(newConfig);
            if (!parseResult.success) {
                return {
                    success: false as const,
                    error: `Validation error in ${filename}: ${parseResult.error.message}`,
                    zodErrors: parseResult.error,
                };
            }

            // Step 5: Create backup
            await this.createBackup(filename);

            // Step 6: Write to temp file
            const tmpPath = path.join(this.configDir, `${filename}.tmp`);
            const yamlString = yamlStringify(parseResult.data, { lineWidth: 120 });
            await fs.writeFile(tmpPath, yamlString, "utf-8");

            // Step 7: Atomic rename
            try {
                await fs.rename(tmpPath, filepath);
            } catch (err) {
                // Clean up temp file on failure
                try {
                    await fs.unlink(tmpPath);
                } catch {
                    // Ignore cleanup failure
                }
                return {
                    success: false as const,
                    error: `Atomic rename failed for ${filename}: ${err instanceof Error ? err.message : String(err)}`,
                };
            }

            // Step 9: Update in-memory cache
            this.setCache(file, parseResult.data);

            // Shell 17 M1.5 — notify downstream caches before returning so
            // callers observe a consistent view (e.g. ValuesEngine fragments
            // already reflect the new operator config).
            this.fireReloadListeners();

            // Step 10: Retention cleanup
            await this.cleanupHistory(filename);

            // Check hot-reload exclusion (§5.5)
            const warnings: string[] = [];
            if (
                file === "operator" &&
                this.startupNetworkMode !== null
            ) {
                const newOp = parseResult.data as OperatorConfig;
                if (newOp.security.network_mode !== this.startupNetworkMode) {
                    warnings.push(
                        "network_mode change detected – restart required to apply.",
                    );
                }
            }

            return { success: true as const, warnings };
        });
    }

    // -----------------------------------------------------------------------
    // rollback() — Restore previous version (§5.2)
    // -----------------------------------------------------------------------

    async rollback(
        file: ConfigFile,
        timestamp: string,
    ): Promise<ConfigUpdateResult> {
        const filename = FILE_NAMES[file];
        const backupPath = path.join(
            this.historyDir,
            `${filename}.${timestamp}.bak`,
        );

        // Check if backup exists
        try {
            await fs.access(backupPath);
        } catch {
            return {
                success: false as const,
                error: `Backup not found: ${filename}.${timestamp}.bak`,
            };
        }

        // Read and validate backup
        let backupContent: string;
        try {
            backupContent = await fs.readFile(backupPath, "utf-8");
        } catch (err) {
            return {
                success: false as const,
                error: `Failed to read backup: ${err instanceof Error ? err.message : String(err)}`,
            };
        }

        let backupData: unknown;
        try {
            backupData = yamlParse(backupContent);
        } catch (err) {
            return {
                success: false as const,
                error: `YAML parse error in backup: ${err instanceof Error ? err.message : String(err)}`,
            };
        }

        const schema = SCHEMAS[file];
        const parseResult = schema.safeParse(backupData);
        if (!parseResult.success) {
            return {
                success: false as const,
                error: `Backup validation failed: ${parseResult.error.message}`,
                zodErrors: parseResult.error,
            };
        }

        // Apply via update() flow (includes backup of current, atomic write, etc.)
        const result = await this.update(file, () => parseResult.data as OperatorConfig | FiltersConfig | PlatformsConfig);

        // Shell 4 Module 3 — Point #3: Config rollback
        if (result.success) {
            this.audit?.log("operator", "config_rollback", file, {
                file,
                timestamp,
            });
        }

        return result;
    }

    // -----------------------------------------------------------------------
    // listHistory() — List available backups
    // -----------------------------------------------------------------------

    async listHistory(
        file: ConfigFile,
    ): Promise<{ timestamp: string; filename: string }[]> {
        const filename = FILE_NAMES[file];
        const prefix = `${filename}.`;
        const suffix = ".bak";

        let entries: string[];
        try {
            entries = await fs.readdir(this.historyDir);
        } catch {
            return [];
        }

        const results: { timestamp: string; filename: string }[] = [];
        for (const entry of entries) {
            if (entry.startsWith(prefix) && entry.endsWith(suffix)) {
                const timestamp = entry.slice(
                    prefix.length,
                    entry.length - suffix.length,
                );
                results.push({ timestamp, filename: entry });
            }
        }

        // Sort newest first
        results.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        return results;
    }

    // -----------------------------------------------------------------------
    // reload() — Hot-reload (§5.5)
    // -----------------------------------------------------------------------

    async reload(): Promise<ConfigReloadResult> {
        const warnings: string[] = [];

        // Attempt to load all three configs from disk
        let newOperator: OperatorConfig;
        let newFilters: FiltersConfig;
        let newPlatforms: PlatformsConfig;

        try {
            newOperator = await this.loadAndValidateFile("operator", OperatorConfigSchema) as OperatorConfig;
            newFilters = await this.loadAndValidateFile("filters", FiltersConfigSchema) as FiltersConfig;
            newPlatforms = await this.loadAndValidateFile("platforms", PlatformsConfigSchema) as PlatformsConfig;
        } catch (err) {
            return {
                success: false as const,
                error: `Reload failed: ${err instanceof Error ? err.message : String(err)}`,
            };
        }

        // Check network_mode exclusion (§5.5)
        if (
            this.startupNetworkMode !== null &&
            newOperator.security.network_mode !== this.startupNetworkMode
        ) {
            warnings.push(
                "network_mode change detected – restart required to apply.",
            );
            // Override network_mode in cache to keep startup value
            newOperator = {
                ...newOperator,
                security: {
                    ...newOperator.security,
                    network_mode: this.startupNetworkMode,
                    // If reverting to non-hybrid, clear endpoints to satisfy refine
                    ...(this.startupNetworkMode !== "hybrid"
                        ? { allowed_endpoints: [] }
                        : {}),
                },
            };
        }

        // Update cache
        this.operatorConfig = newOperator;
        this.filtersConfig = newFilters;
        this.platformsConfig = newPlatforms;

        // Shell 17 M1.5 — fan out to downstream caches (ValuesEngine etc.).
        this.fireReloadListeners();

        // Shell 4 Module 3 — Point #4: Config hot-reload
        this.audit?.log("system", "config_hot_reload", "config", {
            warnings,
        });

        return { success: true as const, warnings };
    }

    // -----------------------------------------------------------------------
    // Private helpers
    // -----------------------------------------------------------------------

    private async loadAndValidateFile(
        file: ConfigFile,
        schema: z.ZodTypeAny,
    ): Promise<unknown> {
        const filename = FILE_NAMES[file];
        const filepath = path.join(this.configDir, filename);

        // Read file
        let raw: string;
        try {
            raw = await fs.readFile(filepath, "utf-8");
        } catch {
            throw new ConfigValidationError(
                filename,
                `Config file not found: ${filename}`,
            );
        }

        // Parse YAML
        let data: unknown;
        try {
            data = yamlParse(raw);
        } catch (err) {
            throw new ConfigValidationError(
                filename,
                `YAML parse error in ${filename}: ${err instanceof Error ? err.message : String(err)}`,
            );
        }

        // Validate with Zod
        const result = schema.safeParse(data);
        if (!result.success) {
            throw new ConfigValidationError(
                filename,
                `Validation error in ${filename}: ${result.error.message}`,
                result.error,
            );
        }

        return result.data;
    }

    private async createBackup(filename: string): Promise<void> {
        const sourcePath = path.join(this.configDir, filename);
        const timestamp = new Date()
            .toISOString()
            .replace(/:/g, "-");
        const backupPath = path.join(
            this.historyDir,
            `${filename}.${timestamp}.bak`,
        );
        await fs.copyFile(sourcePath, backupPath);
    }

    private async cleanupHistory(filename: string): Promise<void> {
        const prefix = `${filename}.`;
        const suffix = ".bak";

        let entries: string[];
        try {
            entries = await fs.readdir(this.historyDir);
        } catch {
            return;
        }

        const backups = entries
            .filter((e) => e.startsWith(prefix) && e.endsWith(suffix))
            .sort(); // Ascending by timestamp

        if (backups.length > this.maxHistoryVersions) {
            const toDelete = backups.slice(
                0,
                backups.length - this.maxHistoryVersions,
            );
            for (const file of toDelete) {
                try {
                    await fs.unlink(path.join(this.historyDir, file));
                } catch {
                    // Best-effort retention — log warning but don't break flow
                }
            }
        }
    }

    private setCache(
        file: ConfigFile,
        data: OperatorConfig | FiltersConfig | PlatformsConfig,
    ): void {
        switch (file) {
            case "operator":
                this.operatorConfig = data as OperatorConfig;
                break;
            case "filters":
                this.filtersConfig = data as FiltersConfig;
                break;
            case "platforms":
                this.platformsConfig = data as PlatformsConfig;
                break;
        }
    }

    private withLock<T>(fn: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(
                    new ConfigLockTimeoutError(
                        "Config write lock timeout (5s) — possible stuck write",
                    ),
                );
            }, this.lockTimeoutMs);

            this.writeQueue = this.writeQueue
                .then(() => fn())
                .then((result) => {
                    clearTimeout(timeout);
                    resolve(result);
                })
                .catch((err) => {
                    clearTimeout(timeout);
                    reject(err as Error);
                });
        });
    }
}
