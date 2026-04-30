// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getApiClient } from '../api/client';
import type { PairingWindowOpenResponse, PairingWindowStatus } from '../api/client';

/**
 * Owns a single pairing-window lifecycle. Caller opens a window, displays
 * the returned code + QR, and this hook polls `/status` every 2s until it
 * reports inactive (phone consumed the code OR window expired OR admin
 * cancelled) — then calls `onComplete`.
 */
export function usePairingWindow(opts: { onComplete?: () => void } = {}) {
    const [open, setOpen] = useState<PairingWindowOpenResponse | null>(null);
    const [status, setStatus] = useState<PairingWindowStatus | null>(null);
    const [error, setError] = useState<string | null>(null);
    const onCompleteRef = useRef(opts.onComplete);
    useLayoutEffect(() => {
        onCompleteRef.current = opts.onComplete;
    }, [opts.onComplete]);

    const openNew = useCallback(async (deviceName: string) => {
        setError(null);
        try {
            const res = await getApiClient().openPairingWindow('new', deviceName);
            setOpen(res);
            return res;
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to open pairing window';
            setError(msg);
            throw err;
        }
    }, []);

    const cancel = useCallback(async () => {
        try {
            await getApiClient().cancelPairingWindow();
        } finally {
            setOpen(null);
            setStatus(null);
        }
    }, []);

    const reset = useCallback(() => {
        setOpen(null);
        setStatus(null);
        setError(null);
    }, []);

    // Poll /status while a window is open
    useEffect(() => {
        if (!open) return;
        let cancelled = false;

        const tick = async () => {
            try {
                const s = await getApiClient().getPairingWindowStatus();
                if (cancelled) return;
                setStatus(s);
                if (!s.active) {
                    setOpen(null);
                    onCompleteRef.current?.();
                }
            } catch {
                // Transient polling error — ignore; next tick tries again.
            }
        };

        void tick();
        const id = setInterval(() => { void tick(); }, 2000);
        return () => { cancelled = true; clearInterval(id); };
    }, [open]);

    return { open, status, error, openNew, cancel, reset };
}
