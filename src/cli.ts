// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 6 — CLI Argument Parser
 *
 * Simple argument parser for the application entry point.
 * No external dependencies — pure TypeScript.
 *
 * @module cli
 */

export interface CliOptions {
    /** Config directory path */
    configDir: string;
    /** HTTP server port override */
    port?: number;
    /** HTTP server host override */
    host?: string;
    /** Run one pipeline cycle and exit */
    triggerOnce: boolean;
    /** Disable automatic scheduler */
    noScheduler: boolean;
    /** Skip integrity check at startup (requires stdin confirmation) */
    skipIntegrity: boolean;
    /** Show help and exit */
    help: boolean;
    /** Auth subcommand (status | twitter | repair) — Shell 12 */
    authSubcommand?: string;
}

/**
 * Parse CLI arguments into CliOptions.
 * Accepts an optional `args` parameter for testability (defaults to process.argv.slice(2)).
 */
export function parseCliArgs(args: string[] = process.argv.slice(2)): CliOptions {
    const options: CliOptions = {
        configDir: "./config",
        port: undefined,
        host: undefined,
        triggerOnce: false,
        noScheduler: false,
        skipIntegrity: false,
        help: false,
        authSubcommand: undefined,
    };

    // Check for auth subcommand as first argument
    if (args.length > 0 && args[0] === "auth") {
        options.authSubcommand = args[1] ?? "status";
        return options;
    }

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];

        switch (arg) {
            case "--config-dir":
                options.configDir = args[++i] ?? "./config";
                break;
            case "--port":
                options.port = parseInt(args[++i] ?? "", 10);
                if (isNaN(options.port)) {
                    throw new Error(`Invalid --port value: ${args[i]}`);
                }
                break;
            case "--host":
                options.host = args[++i] ?? "127.0.0.1";
                break;
            case "--trigger-once":
                options.triggerOnce = true;
                break;
            case "--no-scheduler":
                options.noScheduler = true;
                break;
            case "--skip-integrity":
                options.skipIntegrity = true;
                break;
            case "--help":
            case "-h":
                options.help = true;
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }

    return options;
}

/** Print help text to stdout. */
export function printHelp(): void {
    console.log(`
OpenAlter — Content Filtering Pipeline

Usage: node dist/main.js [options]

Options:
  --config-dir <path>  Config directory (default: ./config)
  --port <number>      HTTP server port override
  --host <string>      HTTP server host override
  --trigger-once       Run one pipeline cycle and exit
  --no-scheduler       Start without automatic scheduling
  --skip-integrity     Skip integrity check (requires typing SKIP on stdin)
  --help, -h           Show this help message

Subcommands:
  auth status           List credentials without values
  auth twitter          Start Twitter re-auth flow
  auth repair           Attempt credential store repair
`);
}
