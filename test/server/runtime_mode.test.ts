// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — runtime-mode detection
 */

import { describe, it, expect } from "vitest";
import { detectRuntimeMode } from "../../src/server/runtime_mode.js";

function run(nodeEnv: string | undefined, dockerEnvExists: boolean) {
    return detectRuntimeMode({
        env: { NODE_ENV: nodeEnv } as NodeJS.ProcessEnv,
        fsExistsSync: (p) => p === "/.dockerenv" && dockerEnvExists,
    });
}

describe("detectRuntimeMode", () => {
    it("NODE_ENV=test + no /.dockerenv → dev", () => {
        const m = run("test", false);
        expect(m.kind).toBe("dev");
        expect(m.canRestart).toBe(false);
    });

    it("NODE_ENV=production + /.dockerenv → docker-prod", () => {
        const m = run("production", true);
        expect(m).toEqual({ kind: "docker-prod", canRestart: true });
    });

    it("NODE_ENV=production + no /.dockerenv → host-prod-unsupervised", () => {
        const m = run("production", false);
        expect(m.kind).toBe("host-prod-unsupervised");
        expect(m.canRestart).toBe(false);
    });

    it("NODE_ENV=development + /.dockerenv → dev (NODE_ENV wins)", () => {
        const m = run("development", true);
        expect(m.kind).toBe("dev");
    });

    it("NODE_ENV undefined → dev", () => {
        const m = run(undefined, true);
        expect(m.kind).toBe("dev");
    });
});
