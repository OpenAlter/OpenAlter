// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 1 — Scraper Module Barrel Exports
 *
 * Re-exports all types and classes. Provides createAdapter() factory.
 *
 * @module scraper
 */

export type { ScraperAdapter, ScraperResult, HealthCheckResult, DockerSessionResult, ScraperStatusInfo } from "./adapter.js";
export { FileAdapter } from "./file_adapter.js";
export { StdinAdapter } from "./stdin_adapter.js";
export { buildProxyEnv, resolveProxyUrl } from "./proxy_env.js";
export type { ProxyEnvResult } from "./proxy_env.js";
export { DockerScraperAdapter } from "./docker_adapter.js";
export type { DockerAdapterConfig, DockerAdapterDeps } from "./docker_adapter.js";

import type { ScraperAdapter } from "./adapter.js";
import type { SchedulerConfig, ScraperConfig } from "../config/schemas.js";
import { FileAdapter } from "./file_adapter.js";
import { StdinAdapter } from "./stdin_adapter.js";
import { DockerScraperAdapter } from "./docker_adapter.js";
import type { DockerAdapterConfig, DockerAdapterDeps } from "./docker_adapter.js";

/**
 * Factory function to create the appropriate scraper adapter based on config.
 *
 * Uses exhaustive switch — TypeScript will error if a new adapter variant
 * is added to the enum but not handled here.
 *
 * Note: 'docker' adapter is created via separate createDockerAdapter() factory (Shell 14 M2).
 * This function intentionally throws for 'docker' — caller in main.ts uses
 * createDockerAdapter() directly when scheduler.adapter === 'docker'.
 */
export function createAdapter(config: {
    scheduler: Pick<SchedulerConfig, "adapter">;
    scraper: ScraperConfig;
}): ScraperAdapter {
    switch (config.scheduler.adapter) {
        case "file":
            return new FileAdapter(config.scraper.file_adapter);
        case "stdin":
            return new StdinAdapter();
        case "docker":
            throw new Error(
                "Docker adapter must be created via createDockerAdapter(). " +
                "Do not pass adapter='docker' to createAdapter().",
            );
        default: {
            const exhaustive: never = config.scheduler.adapter;
            throw new Error(`Unknown adapter: ${exhaustive}`);
        }
    }
}

/**
 * Factory for DockerScraperAdapter (Shell 14).
 * Called from main.ts when scheduler.adapter === 'docker'.
 * createAdapter() remains unchanged (throws for 'docker').
 */
export function createDockerAdapter(
    config: DockerAdapterConfig,
    deps: DockerAdapterDeps,
): DockerScraperAdapter {
    return new DockerScraperAdapter(config, deps);
}

