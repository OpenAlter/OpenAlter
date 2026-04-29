// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";

/**
 * List names of all containers (running + exited) using a given image.
 * Returns [] if docker is unavailable, errors, or has no matches. Never throws.
 *
 * Used at openalter startup/shutdown to identify orphan scraper containers
 * spawned via the Docker socket — those aren't visible to docker-compose
 * teardown because they were spawned outside the compose lifecycle.
 */
export function listContainersByImage(image: string): Promise<string[]> {
    return new Promise((resolve) => {
        try {
            const proc = spawn(
                "docker",
                [
                    "ps",
                    "--all",
                    "--filter",
                    `ancestor=${image}`,
                    "--format",
                    "{{.Names}}",
                ],
                { stdio: ["ignore", "pipe", "pipe"] },
            );

            let stdout = "";
            proc.stdout?.on("data", (chunk: Buffer) => {
                stdout += chunk.toString();
            });
            proc.on("error", () => resolve([]));
            proc.on("close", (code) => {
                if (code !== 0) {
                    resolve([]);
                    return;
                }
                resolve(
                    stdout
                        .split("\n")
                        .map((s) => s.trim())
                        .filter(Boolean),
                );
            });
        } catch {
            resolve([]);
        }
    });
}

/**
 * Force-remove a container by name. Idempotent — resolves silently if the
 * container is already gone, docker is unavailable, or the command errors.
 * Never throws.
 */
export function removeContainer(name: string): Promise<void> {
    return new Promise((resolve) => {
        try {
            const proc = spawn("docker", ["rm", "--force", name], {
                stdio: ["ignore", "ignore", "ignore"],
            });
            proc.on("error", () => resolve());
            proc.on("close", () => resolve());
        } catch {
            resolve();
        }
    });
}
