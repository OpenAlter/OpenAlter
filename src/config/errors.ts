// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";

export class ConfigValidationError extends Error {
    constructor(
        public readonly filename: string,
        public readonly detail: string,
        public readonly zodError?: z.ZodError,
    ) {
        super(`Config validation failed for ${filename}: ${detail}`);
        this.name = "ConfigValidationError";
    }
}

export class ConfigLockTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ConfigLockTimeoutError";
    }
}

export class ConfigWriteError extends Error {
    constructor(
        public readonly filename: string,
        public readonly detail: string,
    ) {
        super(`Config write failed for ${filename}: ${detail}`);
        this.name = "ConfigWriteError";
    }
}
