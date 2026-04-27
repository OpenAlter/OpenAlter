// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { SystemStatus, CycleHistoryEntry, AnomalyEntry } from '../types/api';

interface SystemData {
    status: SystemStatus | null;
    cycles: CycleHistoryEntry[];
    anomalies: AnomalyEntry[];
    loading: boolean;
    error: string | null;
}

export function useSystem() {
    const [data, setData] = useState<SystemData>({
        status: null, cycles: [], anomalies: [], loading: true, error: null,
    });

    const fetchAll = useCallback(async () => {
        setData(d => ({ ...d, loading: true, error: null }));
        try {
            const [statusRes, cyclesRes, anomaliesRes] = await Promise.all([
                getApiClient().getSystemStatus(),
                getApiClient().getCycleHistory(20),
                getApiClient().getAnomalies(10),
            ]);
            setData({
                status: statusRes.data,
                cycles: cyclesRes.data,
                anomalies: anomaliesRes.data,
                loading: false,
                error: null,
            });
        } catch (err) {
            setData(d => ({
                ...d,
                loading: false,
                error: err instanceof Error ? err.message : 'Failed to load system status',
            }));
        }
    }, []);

    useEffect(() => { fetchAll(); }, [fetchAll]);

    return { ...data, refetch: fetchAll };
}
