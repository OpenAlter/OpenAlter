// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 5 — CLI Auth Command Handler
 *
 * Handles `shell auth <subcommand>`:
 *   auth status  — list credentials without values
 *   auth twitter — start Twitter re-auth flow
 *   auth repair  — attempt credential store repair
 *
 * SI-20: NEVER prints credential values to stdout/stderr.
 *
 * @module credentials/cli_auth
 */

import path from "node:path";
import { createMasterKeyProvider } from "./master_key_provider.js";
import { CredentialManager } from "./manager.js";

// ── Types ──

export interface AuthCommandResult {
    exitCode: number;
    output: string[];
}

// ── Relative time helper ──

function relativeTime(dateStr?: string): string {
    if (!dateStr) return "Never";
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
}

// ── Status icons ──

function statusIcon(status: string): string {
    switch (status) {
        case "active":
            return "✅";
        case "expired":
            return "⚠️";
        default:
            return "❌";
    }
}

// ── Auth status command ──

export async function runAuthStatus(
    configDir: string,
): Promise<AuthCommandResult> {
    const output: string[] = [];

    try {
        const mkp = createMasterKeyProvider();
        await mkp.unlock();

        const cm = new CredentialManager({
            storePath: path.join(configDir, "credentials.enc"),
            masterKeyProvider: mkp,
        });
        await cm.initialize();

        const creds = cm.list();
        mkp.lock();

        if (creds.length === 0) {
            output.push("No credentials configured.");
            return { exitCode: 0, output };
        }

        output.push("Credentials:");
        output.push("──────────────────────────────────────");
        for (const c of creds) {
            const parts = [
                c.id.padEnd(20),
                `${statusIcon(c.status)} ${c.status.padEnd(16)}`,
                c.associated_handle ?? "",
                relativeTime(c.last_used),
            ].filter(Boolean);
            output.push(parts.join("  "));
        }
        output.push("──────────────────────────────────────");

        return { exitCode: 0, output };
    } catch (err) {
        output.push(`Error: ${(err as Error).message}`);
        return { exitCode: 1, output };
    }
}

// ── Auth repair command ──

export async function runAuthRepair(
    configDir: string,
): Promise<AuthCommandResult> {
    const output: string[] = [];

    try {
        const mkp = createMasterKeyProvider();
        await mkp.unlock();

        const cm = new CredentialManager({
            storePath: path.join(configDir, "credentials.enc"),
            masterKeyProvider: mkp,
        });

        const result = await cm.repair();
        mkp.lock();

        output.push(result.message);
        return { exitCode: 0, output };
    } catch (err) {
        output.push(`Repair failed: ${(err as Error).message}`);
        return { exitCode: 0, output }; // Always exit 0 — repair is best-effort
    }
}

// ── Dispatch ──

export async function handleAuthCommand(
    subcommand: string,
    configDir: string,
): Promise<AuthCommandResult> {
    switch (subcommand) {
        case "status":
            return runAuthStatus(configDir);
        case "repair":
            return runAuthRepair(configDir);
        case "twitter":
            // Requires startReauthFlow which needs full credential manager
            return {
                exitCode: 1,
                output: [
                    "Twitter re-auth requires the full server. Use the Dashboard or POST /api/v1/credentials/twitter/reauth.",
                ],
            };
        default:
            return {
                exitCode: 1,
                output: [
                    `Unknown auth subcommand: ${subcommand}`,
                    "Usage: shell auth <status|twitter|repair>",
                ],
            };
    }
}
