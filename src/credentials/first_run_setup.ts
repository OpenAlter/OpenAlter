// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * First-Run Key Setup — wallet-style "save your keys, then verify" onboarding.
 *
 * On a fresh interactive install OpenAlter generates two secrets the operator
 * must keep:
 *   - API token  — the Dashboard uses it to sign in.
 *   - Master key — encrypts the stored platform sessions (credentials.enc).
 *
 * This module displays both, then forces the operator to re-enter both — the
 * way a crypto wallet confirms a seed phrase — before setup may complete. Keys
 * are generated exactly ONCE and are never regenerated on a mismatch; the
 * operator can redisplay them (type "show") and retry until both match.
 *
 * Scope: this module owns generation + display + verification only. Persistence
 * is the caller's job and uses the existing storage paths (operator.yaml for
 * the API token; the .master-key file / MASTER_KEY env for the master key).
 *
 * @module credentials/first_run_setup
 */

export interface FirstRunKeys {
    /** 64-char hex API token (operator.yaml `server.api_token`). */
    apiToken: string;
    /** 64-char hex master key (the MASTER_KEY value). */
    masterKey: string;
}

export interface FirstRunSetupDeps {
    /** Generate the API token. Injected so the caller reuses its own generator. */
    generateApiToken: () => string;
    /** Generate the master key (64-char hex). */
    generateMasterKey: () => string;
    /** Prompt the operator for one line of input; resolves to the trimmed answer. */
    prompt: (question: string) => Promise<string>;
    /** Emit one display line to the operator (typically stderr). */
    log: (line: string) => void;
}

const RULE = "═".repeat(63);
const THIN = "─".repeat(59);

/** Trimmed exact comparison — re-entry confirmation, not an auth boundary. */
function matchesKey(entry: string, expected: string): boolean {
    const a = entry.trim();
    const b = expected.trim();
    return a.length === b.length && a === b;
}

function displayKeys(keys: FirstRunKeys, log: (line: string) => void): void {
    log("");
    log(RULE);
    log("  OpenAlter — First-Run Setup: Save Your Keys");
    log(RULE);
    log("This is a fresh install. OpenAlter generated two secrets you");
    log("MUST save now. They are shown ONCE.");
    log("");
    log("  API TOKEN  -> the Dashboard uses this to sign in.");
    log("  MASTER KEY -> encrypts your stored platform sessions.");
    log("                Lose it and every platform must be re-paired.");
    log("");
    log(`  ${THIN}`);
    log("  API TOKEN:");
    log(`    ${keys.apiToken}`);
    log("  MASTER KEY:");
    log(`    ${keys.masterKey}`);
    log(`  ${THIN}`);
    log("");
    log("Copy BOTH into a password manager now.");
}

/**
 * Run the display -> save -> verify loop. Returns the verified keys once the
 * operator re-enters both correctly. Generates each key exactly once; a
 * mismatch never regenerates, it only re-prompts. Typing "show" at either
 * re-entry prompt redisplays the keys and restarts the re-entry.
 */
export async function runFirstRunKeySetup(
    deps: FirstRunSetupDeps,
): Promise<FirstRunKeys> {
    const { generateApiToken, generateMasterKey, prompt, log } = deps;

    // Generate exactly once. Captured here so retries can never change them.
    const keys: FirstRunKeys = {
        apiToken: generateApiToken(),
        masterKey: generateMasterKey(),
    };

    displayKeys(keys, log);
    await prompt("Press ENTER when you have saved them... ");

    // Wallet-style full re-entry of BOTH keys, looping until both match.
    for (;;) {
        const tokenEntry = await prompt("Re-enter API TOKEN:  ");
        if (tokenEntry.trim().toLowerCase() === "show") {
            displayKeys(keys, log);
            continue;
        }

        const masterEntry = await prompt("Re-enter MASTER KEY: ");
        if (masterEntry.trim().toLowerCase() === "show") {
            displayKeys(keys, log);
            continue;
        }

        const tokenOk = matchesKey(tokenEntry, keys.apiToken);
        const masterOk = matchesKey(masterEntry, keys.masterKey);

        if (tokenOk && masterOk) {
            log("");
            log("[OK] Both keys verified.");
            return keys;
        }

        log("");
        if (!tokenOk) log("[X] The API TOKEN you re-entered does not match.");
        if (!masterOk) log("[X] The MASTER KEY you re-entered does not match.");
        log('Keys were NOT regenerated. Type "show" to display them again,');
        log("then re-enter both. Let's try again.");
        log("");
    }
}
