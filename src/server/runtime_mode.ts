// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Runtime-mode detection for the dashboard Restart button.
 *
 * `docker-prod` is the only mode where a graceful shutdown actually results
 * in the process coming back up (Docker's `restart: unless-stopped` policy).
 * Outside Docker there's no supervisor wired up in v1, so the button falls
 * back to a disabled tooltip.
 */

import { existsSync } from "node:fs";

export type RuntimeMode =
    | { kind: "docker-prod"; canRestart: true }
    | { kind: "host-prod-unsupervised"; canRestart: false; reason: "no supervisor detected" }
    | { kind: "dev"; canRestart: false; reason: "dev mode (tsx watch — edit a file to reload)" };

export interface DetectRuntimeModeOpts {
    fsExistsSync?: (path: string) => boolean;
    env?: NodeJS.ProcessEnv;
}

export function detectRuntimeMode(opts: DetectRuntimeModeOpts = {}): RuntimeMode {
    const env = opts.env ?? process.env;
    const fsExists = opts.fsExistsSync ?? existsSync;

    if (env.NODE_ENV !== "production") {
        return {
            kind: "dev",
            canRestart: false,
            reason: "dev mode (tsx watch — edit a file to reload)",
        };
    }

    if (fsExists("/.dockerenv")) {
        return { kind: "docker-prod", canRestart: true };
    }

    return {
        kind: "host-prod-unsupervised",
        canRestart: false,
        reason: "no supervisor detected",
    };
}
