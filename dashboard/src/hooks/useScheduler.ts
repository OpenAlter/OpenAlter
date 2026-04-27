// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { SchedulerStatus } from '../types/api';

export function useScheduler() {
    const [status, setStatus] = useState<SchedulerStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [actionLoading, setActionLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const fetchStatus = useCallback(async () => {
        try {
            const res = await getApiClient().getSchedulerStatus();
            setStatus(res.data);
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load scheduler');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { fetchStatus(); }, [fetchStatus]);

    const doAction = async (action: () => Promise<unknown>) => {
        setActionLoading(true);
        setError(null);
        try {
            await action();
            await fetchStatus();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Action failed');
        } finally {
            setActionLoading(false);
        }
    };

    const client = getApiClient();
    const start = () => doAction(() => client.startScheduler());
    const stop = () => doAction(() => client.stopScheduler());
    const trigger = () => doAction(() => client.triggerCycle());
    const pause = () => doAction(() => client.pauseScheduler());
    const resume = () => doAction(() => client.resumeScheduler());

    return { status, loading, actionLoading, error, start, stop, trigger, pause, resume, refetch: fetchStatus };
}
