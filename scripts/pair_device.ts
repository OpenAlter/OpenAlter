#!/usr/bin/env tsx

// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — pair-device CLI
 *
 * Thin HTTP client for the /api/v1/mobile/pairing-window admin endpoint. All
 * pairing-window state lives in the server process; this script does not
 * mutate DB or in-memory state directly.
 *
 * Usage:
 *   npm run pair-device -- "iPhone" [--ttl 90]
 *   npm run pair-device -- --cancel
 */

import path from "node:path";
import qrcode from "qrcode-terminal";
import { ConfigManager } from "../src/config/manager.js";

interface Args {
    deviceName?: string;
    ttlDays?: number;
    cancel: boolean;
    help: boolean;
}

function parseArgs(argv: string[]): Args {
    const args: Args = { cancel: false, help: false };
    let i = 0;
    while (i < argv.length) {
        const a = argv[i];
        if (a === "--help" || a === "-h") {
            args.help = true;
        } else if (a === "--cancel") {
            args.cancel = true;
        } else if (a === "--ttl") {
            const v = argv[++i];
            if (!v) throw new Error("--ttl requires a number of days");
            args.ttlDays = Number(v);
            if (!Number.isFinite(args.ttlDays) || args.ttlDays <= 0) {
                throw new Error(`invalid --ttl value: ${v}`);
            }
        } else if (!a.startsWith("--") && !args.deviceName) {
            args.deviceName = a;
        } else {
            throw new Error(`unknown argument: ${a}`);
        }
        i++;
    }
    return args;
}

function printHelp(): void {
    console.log(`Usage:
  npm run pair-device -- "<device name>" [--ttl <days>]
  npm run pair-device -- --cancel

Opens a pairing window on the server and prints the challenge code (and a
QR-encoded openalter:// URL). The token itself is issued directly to the
phone during pairing and never appears on this terminal.`);
}

async function main(): Promise<void> {
    let parsed: Args;
    try {
        parsed = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`error: ${(err as Error).message}`);
        printHelp();
        process.exit(2);
    }

    if (parsed.help) {
        printHelp();
        process.exit(0);
    }

    const configDir = process.env.CONFIG_DIR
        ? path.resolve(process.env.CONFIG_DIR)
        : path.resolve(process.cwd(), "config");
    const cm = new ConfigManager(configDir);
    await cm.loadAll();
    const config = cm.getOperatorConfig();

    if (!config.mobile.enabled) {
        console.error(
            "error: mobile bridge is disabled (set mobile.enabled: true in config/operator.yaml and restart the server).",
        );
        process.exit(1);
    }

    const apiToken = config.server.api_token;
    if (!apiToken) {
        console.error("error: server.api_token is empty in operator.yaml.");
        process.exit(1);
    }

    const mobilePort = config.mobile.port;
    const base = `http://127.0.0.1:${mobilePort}`;

    if (parsed.cancel) {
        const res = await fetch(`${base}/api/v1/mobile/pairing-window`, {
            method: "DELETE",
            headers: { authorization: `Bearer ${apiToken}` },
        });
        if (res.status !== 204) {
            console.error(`error: unexpected status ${res.status} from server.`);
            process.exit(1);
        }
        console.log("Pairing window cleared.");
        return;
    }

    if (!parsed.deviceName) {
        console.error("error: device name is required. Example: npm run pair-device -- \"iPhone\"");
        printHelp();
        process.exit(2);
    }

    const body = {
        mode: "new" as const,
        deviceName: parsed.deviceName,
        ttlDays: parsed.ttlDays ?? config.mobile.default_token_ttl_days,
    };

    const res = await fetch(`${base}/api/v1/mobile/pairing-window`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiToken}`,
        },
        body: JSON.stringify(body),
    });

    if (res.status === 409) {
        const payload = await res.json().catch(() => ({}));
        console.error(
            `error: another pairing window is already active (expires in ~${payload.expiresIn ?? "?"}s). `
            + `Run: npm run pair-device -- --cancel`,
        );
        process.exit(1);
    }

    if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error(`error: server returned ${res.status}: ${text}`);
        process.exit(1);
    }

    const payload = (await res.json()) as { code: string; expiresAt: string };
    const tailscaleIp = config.mobile.tailscale_interface_ip;
    const pairUrl = `openalter://pair?host=${tailscaleIp}:${mobilePort}&code=${payload.code}`;

    console.log("");
    console.log(`Pairing window open for "${parsed.deviceName}".`);
    console.log(`Code:    ${payload.code}`);
    console.log(`Expires: ${payload.expiresAt}`);
    console.log("");
    console.log("Scan this QR with the OpenAlter phone app:");
    console.log("");
    qrcode.generate(pairUrl, { small: true });
    console.log("");
    console.log(`URL: ${pairUrl}`);
    console.log("");
    console.log("Press Ctrl-C to cancel (the window also closes on first successful pair).");

    process.on("SIGINT", () => {
        void (async () => {
            try {
                await fetch(`${base}/api/v1/mobile/pairing-window`, {
                    method: "DELETE",
                    headers: { authorization: `Bearer ${apiToken}` },
                });
                console.log("\nPairing window cancelled.");
            } catch {
                /* best-effort cleanup */
            }
            process.exit(130);
        })();
    });
}

void main().catch((err) => {
    console.error(`fatal: ${(err as Error).message}`);
    process.exit(1);
});
