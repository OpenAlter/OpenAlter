// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { OutboundQueueEntry, OutboundStatus, EditResult } from '../types/api';

export function useOutbound() {
    const [pending, setPending] = useState<OutboundQueueEntry[]>([]);
    const [status, setStatus] = useState<OutboundStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setError(null);
        try {
            const [p, s] = await Promise.all([
                getApiClient().getOutboundPending(),
                getApiClient().getOutboundStatus(),
            ]);
            setPending(p);
            setStatus(s);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load outbound');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
        const interval = setInterval(refresh, 5_000);
        return () => clearInterval(interval);
    }, [refresh]);

    const approve = useCallback(async (id: number, textHash: string) => {
        await getApiClient().approveOutbound(id, textHash);
        await refresh();
    }, [refresh]);

    const edit = useCallback(async (id: number, text: string): Promise<EditResult> => {
        const result = await getApiClient().editOutbound(id, text);
        await refresh();
        return result;
    }, [refresh]);

    const discard = useCallback(async (id: number) => {
        await getApiClient().discardOutbound(id);
        await refresh();
    }, [refresh]);

    const killSwitch = useCallback(async () => {
        await getApiClient().killSwitchOutbound();
        await refresh();
    }, [refresh]);

    return { pending, status, loading, error, approve, edit, discard, killSwitch, refresh };
}

export function useOutboundBadge() {
    const [count, setCount] = useState(0);

    const fetchBadge = useCallback(async () => {
        try {
            const pending = await getApiClient().getOutboundPending();
            setCount(pending.length);
        } catch {
            // Badge fetch failure is not critical
        }
    }, []);

    useEffect(() => {
        fetchBadge();
        const interval = setInterval(fetchBadge, 15_000);
        return () => clearInterval(interval);
    }, [fetchBadge]);

    return { count };
}
