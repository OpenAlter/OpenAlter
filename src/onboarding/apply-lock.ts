// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — module-level apply lock.
 *
 * Ensures at most ONE /onboarding/apply is running at a time, process-wide.
 * Second concurrent caller resolves with `{ locked: true }` so the HTTP
 * route can return 409 without mutating state. Complements ConfigManager's
 * FIFO write queue (which serialises two apply()s) by rejecting the second
 * up-front instead of queuing it.
 */

let running = false;

export async function runWithApplyLock<T>(
    fn: () => Promise<T>,
): Promise<{ locked: false; value: T } | { locked: true }> {
    if (running) return { locked: true };
    running = true;
    try {
        const value = await fn();
        return { locked: false, value };
    } finally {
        running = false;
    }
}

/** Test-only — forcibly clear the lock between suites. */
export function __resetApplyLockForTests(): void {
    running = false;
}
