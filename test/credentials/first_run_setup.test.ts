// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the wallet-style first-run key setup flow and the .env upsert
 * helper used by `pnpm run setup:keys`.
 */

import { describe, it, expect, vi } from "vitest";
import {
    runFirstRunKeySetup,
    type FirstRunSetupDeps,
} from "../../src/credentials/first_run_setup.js";
import {
    upsertEnvVar,
    envDefines,
    readEnvVar,
    evaluateSetup,
} from "../../scripts/setup_keys.js";

const API_TOKEN = "a".repeat(64);
const MASTER_KEY = "b".repeat(64);

/**
 * Build deps whose prompt() returns the queued answers in order. The first
 * prompt is the "press ENTER when saved" gate; the rest are re-entry answers.
 * `log` collects every displayed line for assertions.
 */
function makeDeps(answers: string[]): {
    deps: FirstRunSetupDeps;
    logs: string[];
    generated: { api: number; master: number };
} {
    const logs: string[] = [];
    const generated = { api: 0, master: 0 };
    const queue = [...answers];
    const deps: FirstRunSetupDeps = {
        generateApiToken: () => {
            generated.api++;
            return API_TOKEN;
        },
        generateMasterKey: () => {
            generated.master++;
            return MASTER_KEY;
        },
        prompt: vi.fn(async () => queue.shift() ?? ""),
        log: (line) => logs.push(line),
    };
    return { deps, logs, generated };
}

describe("runFirstRunKeySetup", () => {
    it("happy path: correct re-entry of both keys returns the generated keys", async () => {
        const { deps, logs } = makeDeps(["", API_TOKEN, MASTER_KEY]);

        const keys = await runFirstRunKeySetup(deps);

        expect(keys).toEqual({ apiToken: API_TOKEN, masterKey: MASTER_KEY });
        // Keys are displayed at least once.
        expect(logs.some((l) => l.includes(API_TOKEN))).toBe(true);
        expect(logs.some((l) => l.includes(MASTER_KEY))).toBe(true);
        expect(logs.some((l) => l.includes("Both keys verified"))).toBe(true);
    });

    it("generates each key exactly once, even across a mismatch + retry", async () => {
        const { deps, generated } = makeDeps([
            "", // saved gate
            "wrong-token", // first attempt, API token wrong
            MASTER_KEY,
            API_TOKEN, // retry, both correct
            MASTER_KEY,
        ]);

        const keys = await runFirstRunKeySetup(deps);

        expect(keys.apiToken).toBe(API_TOKEN);
        expect(generated.api).toBe(1);
        expect(generated.master).toBe(1);
    });

    it("API token mismatch is reported and does not regenerate", async () => {
        const { deps, logs } = makeDeps([
            "",
            "deadbeef", // wrong api token
            MASTER_KEY, // correct master
            API_TOKEN, // retry correct
            MASTER_KEY,
        ]);

        const keys = await runFirstRunKeySetup(deps);

        expect(keys.apiToken).toBe(API_TOKEN);
        expect(logs.some((l) => l.includes("API TOKEN you re-entered does not match"))).toBe(true);
        expect(logs.some((l) => l.includes("NOT regenerated"))).toBe(true);
    });

    it("master key mismatch is reported and does not regenerate", async () => {
        const { deps, logs } = makeDeps([
            "",
            API_TOKEN,
            "deadbeef", // wrong master
            API_TOKEN,
            MASTER_KEY,
        ]);

        const keys = await runFirstRunKeySetup(deps);

        expect(keys.masterKey).toBe(MASTER_KEY);
        expect(logs.some((l) => l.includes("MASTER KEY you re-entered does not match"))).toBe(true);
    });

    it('typing "show" redisplays the keys then continues', async () => {
        const { deps, logs } = makeDeps([
            "", // saved gate
            "show", // redisplay request at API token prompt
            API_TOKEN,
            MASTER_KEY,
        ]);

        const keys = await runFirstRunKeySetup(deps);

        expect(keys.apiToken).toBe(API_TOKEN);
        // The keys block (and thus the token) is shown more than once: initial + show.
        const tokenShows = logs.filter((l) => l.includes(API_TOKEN)).length;
        expect(tokenShows).toBeGreaterThanOrEqual(2);
    });

    it("trims surrounding whitespace on re-entry", async () => {
        const { deps } = makeDeps(["", `  ${API_TOKEN}  `, `\t${MASTER_KEY}\t`]);

        // prompt() in real usage already trims, but the wizard must not reject
        // values that arrive with whitespace.
        const keys = await runFirstRunKeySetup(deps);
        expect(keys.apiToken).toBe(API_TOKEN);
    });
});

describe("upsertEnvVar", () => {
    it("creates the variable in empty content with a trailing newline", () => {
        expect(upsertEnvVar("", "MASTER_KEY", "abc")).toBe("MASTER_KEY=abc\n");
    });

    it("appends to existing content, preserving other lines", () => {
        const out = upsertEnvVar("FOO=1\nBAR=2\n", "MASTER_KEY", "abc");
        expect(out).toBe("FOO=1\nBAR=2\nMASTER_KEY=abc\n");
    });

    it("replaces an existing assignment in place", () => {
        const out = upsertEnvVar("FOO=1\nMASTER_KEY=old\nBAR=2\n", "MASTER_KEY", "new");
        expect(out).toBe("FOO=1\nMASTER_KEY=new\nBAR=2\n");
    });

    it("does not touch a commented-out line; appends instead", () => {
        const out = upsertEnvVar("# MASTER_KEY=disabled\n", "MASTER_KEY", "live");
        expect(out).toBe("# MASTER_KEY=disabled\nMASTER_KEY=live\n");
    });

    it("handles content without a trailing newline", () => {
        expect(upsertEnvVar("FOO=1", "MASTER_KEY", "abc")).toBe("FOO=1\nMASTER_KEY=abc\n");
    });
});

describe("envDefines", () => {
    it("detects an uncommented assignment", () => {
        expect(envDefines("MASTER_KEY=x\n", "MASTER_KEY")).toBe(true);
    });

    it("ignores commented assignments", () => {
        expect(envDefines("# MASTER_KEY=x\n", "MASTER_KEY")).toBe(false);
    });

    it("returns false when absent", () => {
        expect(envDefines("FOO=1\nBAR=2\n", "MASTER_KEY")).toBe(false);
    });
});

describe("readEnvVar", () => {
    it("reads an uncommented value", () => {
        expect(readEnvVar("MASTER_KEY=abc\n", "MASTER_KEY")).toBe("abc");
    });
    it("trims surrounding whitespace", () => {
        expect(readEnvVar("MASTER_KEY=  abc  \n", "MASTER_KEY")).toBe("abc");
    });
    it("ignores commented lines", () => {
        expect(readEnvVar("# MASTER_KEY=abc\n", "MASTER_KEY")).toBeUndefined();
    });
    it("returns undefined when absent", () => {
        expect(readEnvVar("FOO=1\n", "MASTER_KEY")).toBeUndefined();
    });
});

describe("evaluateSetup", () => {
    it("ready when both token and a real key are present", () => {
        const s = evaluateSetup("tok", "realkey");
        expect(s.ready).toBe(true);
        expect(s.apiTokenOk).toBe(true);
        expect(s.masterKeyOk).toBe(true);
        expect(s.masterKeyDetail).toBe("set");
    });
    it("not ready without a token", () => {
        expect(evaluateSetup(undefined, "realkey").ready).toBe(false);
        expect(evaluateSetup("   ", "realkey").apiTokenOk).toBe(false);
    });
    it("flags a missing master key", () => {
        const s = evaluateSetup("tok", undefined);
        expect(s.ready).toBe(false);
        expect(s.masterKeyDetail).toBe("missing");
    });
    it("flags an empty master key", () => {
        expect(evaluateSetup("tok", "  ").masterKeyDetail).toBe("empty");
    });
    it("flags the insecure placeholder", () => {
        const s = evaluateSetup("tok", "changeme");
        expect(s.masterKeyOk).toBe(false);
        expect(s.masterKeyDetail).toBe("placeholder");
    });
});
