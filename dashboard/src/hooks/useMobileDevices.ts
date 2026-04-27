// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import { getApiClient } from '../api/client';
import type { MobileDevice, PairingWindowOpenResponse } from '../api/client';

export function useMobileDevices(enabled: boolean = true) {
    const [devices, setDevices] = useState<MobileDevice[] | null>(null);
    const [loading, setLoading] = useState(enabled);
    const [error, setError] = useState<string | null>(null);

    const refetch = useCallback(async () => {
        if (!enabled) { setDevices(null); setLoading(false); return; }
        try {
            const list = await getApiClient().listMobileDevices();
            setDevices(list);
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load devices');
        } finally {
            setLoading(false);
        }
    }, [enabled]);

    useEffect(() => { void refetch(); }, [refetch]);

    const revoke = useCallback(async (id: string) => {
        await getApiClient().revokeMobileDevice(id);
        await refetch();
    }, [refetch]);

    const rotate = useCallback(async (id: string): Promise<PairingWindowOpenResponse> => {
        const res = await getApiClient().rotateMobileDevice(id);
        await refetch();
        return res;
    }, [refetch]);

    return { devices, loading, error, refetch, revoke, rotate };
}
