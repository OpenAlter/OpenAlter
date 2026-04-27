// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import { getApiClient } from '../api/client';
import type { Interest } from '../api/client';

export interface InterestsState {
    interests: Record<string, Interest>;
}

export function useInterests() {
    const [state, setState] = useState<InterestsState | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const refetch = useCallback(async () => {
        try {
            const res = await getApiClient().getInterests();
            setState({ interests: res.interests });
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load interests');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void refetch(); }, [refetch]);

    const put = useCallback(
        async (name: string, interest: Interest): Promise<{ ok: true } | { ok: false; error: string }> => {
            try {
                await getApiClient().putInterest(name, interest);
                await refetch();
                return { ok: true };
            } catch (err) {
                return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
            }
        },
        [refetch],
    );

    const remove = useCallback(
        async (name: string): Promise<{ ok: true } | { ok: false; error: string }> => {
            try {
                await getApiClient().deleteInterest(name);
                await refetch();
                return { ok: true };
            } catch (err) {
                return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
            }
        },
        [refetch],
    );

    return { state, loading, error, put, remove, refetch };
}
