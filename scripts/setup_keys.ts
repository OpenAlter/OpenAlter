#!/usr/bin/env tsx

// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * setup:keys — guided first-run key setup for Docker deployments.
 *
 * Run once on the host, right after `pnpm install`, before `docker:start`:
 *
 *   pnpm run setup:keys
 *
 * Generates the two secrets a fresh install needs, shows them, and forces the
 * operator to re-enter BOTH to confirm they saved them (crypto-wallet style),
 * then writes them where the container reads them:
 *
 *   - API token  -> config/operator.yaml `server.api_token`
 *                   (the config dir is mounted into the container, which then
 *                   skips its own auto-generation).
 *   - MASTER_KEY -> .env  (Docker Compose auto-loads it for
 *                   `${MASTER_KEY}` in docker-compose.yml, so no export step).
 *
 * Refuses to run on an install that already has keys unless `--force` is given,
 * because regenerating MASTER_KEY orphans an existing credentials.enc.
 *
 * @module scripts/setup_keys
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { parse as yamlParse } from "yaml";
import { ConfigManager } from "../src/config/manager.js";
import { ensureConfigScaffold } from "../src/config/scaffold.js";
import { runFirstRunKeySetup } from "../src/credentials/first_run_setup.js";
import { keyFingerprint, PLACEHOLDER_KEY } from "../src/credentials/master_key_provider.js";

interface Args {
    force: boolean;
    help: boolean;
    status: boolean;
    configDir: string;
    envPath: string;
}

function parseArgs(argv: string[]): Args {
    const args: Args = {
        force: false,
        help: false,
        status: false,
        configDir: path.resolve(process.cwd(), "config"),
        envPath: path.resolve(process.cwd(), ".env"),
    };
    let i = 0;
    while (i < argv.length) {
        const a = argv[i];
        if (a === "--") {
            // Tolerate a bare `--` separator (npm/pnpm habit); ignore it.
        } else if (a === "--help" || a === "-h") {
            args.help = true;
        } else if (a === "--status") {
            args.status = true;
        } else if (a === "--force") {
            args.force = true;
        } else if (a === "--config-dir") {
            const v = argv[++i];
            if (!v) throw new Error("--config-dir requires a path");
            args.configDir = path.resolve(v);
        } else if (a === "--env-path") {
            const v = argv[++i];
            if (!v) throw new Error("--env-path requires a path");
            args.envPath = path.resolve(v);
        } else {
            throw new Error(`unknown argument: ${a}`);
        }
        i++;
    }
    return args;
}

function printHelp(): void {
    console.log(`Usage:
  pnpm run setup:keys [--force]
  pnpm run setup:status        (alias for: setup:keys --status)

Generates your API token and MASTER_KEY, displays both, and asks you to
re-enter each one to confirm you saved them. On success it writes the API
token to config/operator.yaml and MASTER_KEY to .env, re-reads both to verify
the writes landed, so a later \`pnpm run docker:start\` picks them up.

Options:
  --status             Report whether setup is complete (reads only, no changes)
                       and exit 0 if ready / 1 if not.
  --force              Regenerate even if keys already exist. WARNING: a new
                       MASTER_KEY cannot decrypt an existing credentials.enc —
                       every paired platform must be re-authenticated.
  --config-dir <path>  Config directory (default: ./config)
  --env-path <path>    .env file to write MASTER_KEY into (default: ./.env)
  --help, -h           Show this help`);
}

/**
 * Upsert `key=value` into a .env file body. Replaces the first uncommented
 * assignment of `key`, otherwise appends it. Other lines are preserved and the
 * result always ends with a single trailing newline. Pure — unit tested.
 */
export function upsertEnvVar(content: string, key: string, value: string): string {
    const newLine = `${key}=${value}`;
    const lines = content.length === 0 ? [] : content.replace(/\n+$/, "").split("\n");
    let found = false;
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trimStart();
        if (trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq > 0 && trimmed.slice(0, eq).trim() === key) {
            lines[i] = newLine;
            found = true;
            break;
        }
    }
    if (!found) lines.push(newLine);
    return lines.join("\n") + "\n";
}

/** Read the value of an uncommented `key=` assignment from a .env body, or undefined. */
export function readEnvVar(content: string, key: string): string | undefined {
    for (const raw of content.split("\n")) {
        const trimmed = raw.trimStart();
        if (trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq > 0 && trimmed.slice(0, eq).trim() === key) {
            return trimmed.slice(eq + 1).trim();
        }
    }
    return undefined;
}

/** True if `key` is defined by an uncommented assignment in a .env body. */
export function envDefines(content: string, key: string): boolean {
    return readEnvVar(content, key) !== undefined;
}

export interface SetupStatus {
    apiTokenOk: boolean;
    apiToken?: string;
    masterKeyOk: boolean;
    masterKeyDetail: "set" | "missing" | "empty" | "placeholder";
    masterKey?: string;
    ready: boolean;
}

/**
 * Pure evaluation of setup completeness from the two persisted values: the
 * api_token read from operator.yaml and the MASTER_KEY read from .env. Used by
 * `--status` and unit-tested. "ready" means a real token AND a real key (not
 * missing/empty/placeholder).
 */
export function evaluateSetup(
    apiToken: string | undefined,
    masterKeyValue: string | undefined,
): SetupStatus {
    const apiTokenOk = !!(apiToken && apiToken.trim());
    let masterKeyOk = false;
    let masterKeyDetail: SetupStatus["masterKeyDetail"];
    if (masterKeyValue === undefined) masterKeyDetail = "missing";
    else if (masterKeyValue.trim() === "") masterKeyDetail = "empty";
    else if (masterKeyValue.trim() === PLACEHOLDER_KEY) masterKeyDetail = "placeholder";
    else {
        masterKeyOk = true;
        masterKeyDetail = "set";
    }
    return {
        apiTokenOk,
        apiToken: apiTokenOk ? apiToken!.trim() : undefined,
        masterKeyOk,
        masterKeyDetail,
        masterKey: masterKeyOk ? masterKeyValue!.trim() : undefined,
        ready: apiTokenOk && masterKeyOk,
    };
}

/** Read `server.api_token` from an operator.yaml, or undefined if absent/unparseable. */
function readOperatorToken(operatorPath: string): string | undefined {
    if (!existsSync(operatorPath)) return undefined;
    try {
        const parsed = yamlParse(readFileSync(operatorPath, "utf-8")) as
            | { server?: { api_token?: string } }
            | null;
        return parsed?.server?.api_token ?? undefined;
    } catch {
        return undefined;
    }
}

/** `--status` mode: report setup completeness (reads only) and exit. */
function runStatus(args: Args): never {
    const operatorPath = path.join(args.configDir, "operator.yaml");
    const token = readOperatorToken(operatorPath);
    const envContent = existsSync(args.envPath)
        ? readFileSync(args.envPath, "utf-8")
        : "";
    const masterKeyValue = readEnvVar(envContent, "MASTER_KEY");
    const st = evaluateSetup(token, masterKeyValue);
    const envExists = existsSync(args.envPath);
    const mark = (ok: boolean) => (ok ? "✓" : "✗");

    console.log("OpenAlter setup status");
    console.log(
        `  API token   ${mark(st.apiTokenOk)}  ${operatorPath} `
        + (st.apiTokenOk ? `(set, ${keyFingerprint(st.apiToken!)})` : "(missing — not set)"),
    );
    console.log(
        `  MASTER_KEY  ${mark(st.masterKeyOk)}  ${args.envPath} `
        + (st.masterKeyOk ? `(set, ${keyFingerprint(st.masterKey!)})` : `(${st.masterKeyDetail})`),
    );
    console.log(
        `  Docker      ${mark(envExists)}  `
        + (envExists
            ? ".env present — Compose auto-loads MASTER_KEY"
            : ".env missing — Compose has no MASTER_KEY to load"),
    );
    console.log("");
    if (st.ready) {
        console.log("=> READY — start with: pnpm run docker:start");
        process.exit(0);
    }
    console.log("=> NOT READY — run: pnpm run setup:keys");
    process.exit(1);
}

function promptStdin(question: string): Promise<string> {
    return new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer.trim());
        });
    });
}

/** 64-char hex secret. Matches generateToken() in src/main.ts. */
function generateKey(): string {
    return randomBytes(32).toString("hex");
}

async function main(): Promise<void> {
    let args: Args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`error: ${(err as Error).message}`);
        printHelp();
        process.exit(2);
    }

    if (args.help) {
        printHelp();
        process.exit(0);
    }

    if (args.status) {
        runStatus(args); // never returns
    }

    const operatorPath = path.join(args.configDir, "operator.yaml");
    const credStorePath = path.join(args.configDir, "credentials.enc");
    const envContent = existsSync(args.envPath)
        ? readFileSync(args.envPath, "utf-8")
        : "";

    // A corrupt operator.yaml must be fixed up front. ensureConfigScaffold
    // below only writes the file when absent, and cm.loadAll() re-parses it —
    // so without this check the failure would only surface AFTER the one-time
    // key ceremony, wasting it. This blocks regardless of --force (a parse
    // error is unrelated to "keys already exist").
    let existingToken = "";
    if (existsSync(operatorPath)) {
        try {
            const parsed = yamlParse(readFileSync(operatorPath, "utf-8")) as
                | { server?: { api_token?: string } }
                | null;
            existingToken = parsed?.server?.api_token ?? "";
        } catch (err) {
            console.error("");
            console.error(`error: ${operatorPath} exists but is not valid YAML:`);
            console.error(`     ${(err as Error).message}`);
            console.error("   Fix or remove it, then re-run `pnpm run setup:keys`.");
            process.exit(1);
        }
    }

    // ── Safety guard: never silently clobber a working install ──
    const reasons: string[] = [];
    if (existsSync(credStorePath)) {
        reasons.push(`an encrypted credential store already exists (${credStorePath})`);
    }
    if (existingToken) {
        reasons.push(`config/operator.yaml already has an API token`);
    }
    if (envDefines(envContent, "MASTER_KEY")) {
        reasons.push(`${args.envPath} already defines MASTER_KEY`);
    }

    if (reasons.length > 0 && !args.force) {
        console.error("");
        console.error("⚠  This looks like an existing install:");
        for (const r of reasons) console.error(`     • ${r}`);
        console.error("");
        console.error("   Generating new keys would lock you out of your encrypted");
        console.error("   credential store — every paired platform would need to be");
        console.error("   re-authenticated. If that is really what you want, re-run with");
        console.error("   --force. Otherwise your keys are already set; nothing to do.");
        console.error("");
        process.exit(1);
    }

    // ── Ensure operator.yaml exists so the token write has a target ──
    await ensureConfigScaffold(args.configDir);

    // ── Wallet-style display + re-entry verification ──
    const keys = await runFirstRunKeySetup({
        generateApiToken: generateKey,
        generateMasterKey: generateKey,
        prompt: promptStdin,
        log: (line) => process.stderr.write(line + "\n"),
    });

    // ── Persist API token via the same write path main.ts uses ──
    // ConfigManager.update() does NOT throw on failure — it returns
    // { success: false, error }. Check it and abort BEFORE touching .env or
    // claiming success, so a failed token write can't leave a half-provisioned
    // install (MASTER_KEY in .env but operator.yaml still tokenless, which would
    // make the container silently mint a different token on next start).
    const cm = new ConfigManager(args.configDir);
    await cm.loadAll();
    const result = await cm.update("operator", (current) => {
        const op = current as Record<string, unknown>;
        const srv = (op.server ?? {}) as Record<string, unknown>;
        return { ...op, server: { ...srv, api_token: keys.apiToken } } as typeof current;
    });
    if (!result.success) {
        console.error("");
        console.error(`✗ Failed to write the API token to ${operatorPath}:`);
        console.error(`     ${result.error}`);
        console.error("   Nothing was saved to .env and setup is NOT complete. Fix the");
        console.error("   problem (e.g. disk space or permissions on the config dir) and");
        console.error("   re-run `pnpm run setup:keys`.");
        process.exit(1);
    }

    // ── Persist MASTER_KEY into .env (Docker Compose auto-loads it) ──
    const updatedEnv = upsertEnvVar(envContent, "MASTER_KEY", keys.masterKey);
    writeFileSync(args.envPath, updatedEnv, { mode: 0o600 });
    chmodSync(args.envPath, 0o600);

    // ── Self-verify: re-read both files and confirm the writes landed ──
    const writtenToken = readOperatorToken(operatorPath);
    const writtenMaster = readEnvVar(
        existsSync(args.envPath) ? readFileSync(args.envPath, "utf-8") : "",
        "MASTER_KEY",
    );
    if (writtenToken !== keys.apiToken || writtenMaster !== keys.masterKey) {
        console.error("");
        console.error("✗ Verification failed — keys on disk do not match what was generated:");
        console.error(`     operator.yaml api_token matches: ${writtenToken === keys.apiToken}`);
        console.error(`     .env MASTER_KEY matches:         ${writtenMaster === keys.masterKey}`);
        console.error("   Setup is NOT complete. Re-run `pnpm run setup:keys --force`.");
        process.exit(1);
    }

    console.log("");
    console.log("✅ Setup verified — both keys saved and re-read from disk:");
    console.log(`     • API token  -> ${operatorPath}   (${keyFingerprint(keys.apiToken)})`);
    console.log(`     • MASTER_KEY -> ${args.envPath}   (${keyFingerprint(keys.masterKey)})`);
    console.log("");
    console.log("Next steps:");
    console.log("     pnpm run setup:docker   # create Docker networks (first time)");
    console.log("     pnpm run build && pnpm run build:scraper");
    console.log("     pnpm run docker:start");
    console.log("");
    console.log("Check anytime with:  pnpm run setup:status");
    console.log("When the Dashboard asks for a token, paste the API token above.");
    console.log("Keep both keys in your password manager — they are not shown again.");

    // One-shot CLI: exit promptly. The readline prompts above leave stdin open,
    // which would otherwise keep the process alive after the work is done.
    process.exit(0);
}

// Only run when executed directly (e.g. `tsx scripts/setup_keys.ts`), not when
// imported (tests import upsertEnvVar / envDefines).
const isMainModule = /[/\\]setup_keys\.[mc]?[jt]s$/.test(process.argv[1] ?? "");
if (isMainModule) {
    void main().catch((err) => {
        console.error(`fatal: ${(err as Error).message}`);
        process.exit(1);
    });
}
