// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';

export interface SetupStatus {
    needsTwitterAuth: boolean;
    needsFirstCycle: boolean;
    needsValues: boolean;
    needsOnboarding: boolean;
    complete: boolean;
}

export function useSetupStatus() {
    const [status, setStatus] = useState<SetupStatus | null>(null);
    const [loading, setLoading] = useState(true);

    const refresh = useCallback(async () => {
        try {
            // Setup status is a public endpoint (no auth required)
            const res = await fetch('/api/v1/setup/status');
            if (res.ok) {
                const data = await res.json() as SetupStatus;
                setStatus(data);
            }
        } catch {
            // Setup status failure is non-fatal — dashboard works without it
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
        // Poll every 30s — setup completion doesn't need instant updates
        const interval = setInterval(refresh, 30_000);
        return () => clearInterval(interval);
    }, [refresh]);

    return { status, loading, refresh };
}
