// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiClient } from '../api/client';

/**
 * Restart polling using uptime comparison:
 *   idle → restarting → done | timeout
 *
 * Rationale: Docker recreate is often <1s end-to-end, shorter than our 2s
 * poll interval, so we cannot reliably catch the 503 "shutting_down" window.
 * Instead we capture /health.uptime BEFORE calling POST /restart, then poll
 * /health and transition to `done` when we observe a 200 with uptime lower
 * than the pre-restart value — that proves the process restarted.
 */
export type RestartState = 'idle' | 'restarting' | 'done' | 'timeout';

const POLL_INTERVAL_MS = 2000;
const WAIT_MAX_MS = 75_000;

interface HealthResult {
    status: number;
    uptime: number | null;
}

async function probeHealth(fetchFn: typeof fetch): Promise<HealthResult> {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), POLL_INTERVAL_MS);
        const res = await fetchFn('/health', { signal: controller.signal });
        clearTimeout(timer);
        let uptime: number | null = null;
        try {
            const body = (await res.json()) as { uptime?: number };
            uptime = typeof body.uptime === 'number' ? body.uptime : null;
        } catch { /* ignore */ }
        return { status: res.status, uptime };
    } catch {
        return { status: 0, uptime: null };
    }
}

export interface UseRestartFlowOpts {
    /** Injection seam for tests. */
    fetchFn?: typeof fetch;
    /** Injection seam for tests — called in place of `window.location.reload`. */
    onDone?: () => void;
}

export function useRestartFlow(opts: UseRestartFlowOpts = {}) {
    const [state, setState] = useState<RestartState>('idle');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const cancelRef = useRef(false);

    const fetchFn = useMemo(
        () => opts.fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)),
        [opts.fetchFn],
    );
    const onDone = useMemo(
        () => opts.onDone ?? (() => window.location.reload()),
        [opts.onDone],
    );

    useEffect(() => () => { cancelRef.current = true; }, []);

    const start = useCallback(async () => {
        if (state !== 'idle' && state !== 'timeout') return;
        setErrorMessage(null);

        const before = await probeHealth(fetchFn);
        const uptimeBefore = before.uptime ?? 0;

        setState('restarting');

        try {
            const res = await getApiClient().restartServer();
            if (!res.ok) {
                setErrorMessage('Server refused the restart request');
                setState('timeout');
                return;
            }
        } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : 'Failed to request restart');
            setState('timeout');
            return;
        }

        const startedAt = Date.now();
        while (true) {
            if (cancelRef.current) return;
            await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
            const probe = await probeHealth(fetchFn);
            if (
                probe.status === 200 &&
                probe.uptime != null &&
                probe.uptime < uptimeBefore
            ) {
                setState('done');
                onDone();
                return;
            }
            if (Date.now() - startedAt > WAIT_MAX_MS) {
                setErrorMessage("Server didn't come back — check Docker logs.");
                setState('timeout');
                return;
            }
        }
    }, [state, fetchFn, onDone]);

    const reset = useCallback(() => {
        setState('idle');
        setErrorMessage(null);
    }, []);

    return { state, errorMessage, start, reset };
}
