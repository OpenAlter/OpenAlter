// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import { getApiClient } from '../api/client';
import type { AllowlistEntry, ConfigPatchResult } from '../api/client';

export interface ConfigState {
    entries: AllowlistEntry[];
    values: Record<string, unknown>;
}

export interface SectionSaveResult {
    saved: string[];
    failed: { path: string; error: string } | null;
    restartRequiredPaths: string[];
}

/**
 * Section-level dirty tracking. Each section form reads `values` on mount,
 * accumulates changes in local state, then calls `saveSection(dirtyFields)`
 * to issue one PATCH per dirty path. Backend is single-path per request; we
 * batch here on the client to present a single Save button per section.
 */
export function useConfig() {
    const [state, setState] = useState<ConfigState | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const refetch = useCallback(async () => {
        try {
            const res = await getApiClient().getConfig();
            setState({ entries: res.entries, values: res.values });
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load config');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void refetch(); }, [refetch]);

    const saveSection = useCallback(
        async (dirty: Record<string, unknown>): Promise<SectionSaveResult> => {
            const client = getApiClient();
            const saved: string[] = [];
            const restartRequiredPaths: string[] = [];
            for (const [path, value] of Object.entries(dirty)) {
                try {
                    const result: ConfigPatchResult = await client.patchConfig(path, value);
                    if (!result.ok) {
                        return {
                            saved,
                            failed: { path, error: result.message ?? result.error ?? 'Unknown error' },
                            restartRequiredPaths,
                        };
                    }
                    saved.push(path);
                    if (result.restartRequired) restartRequiredPaths.push(path);
                } catch (err) {
                    return {
                        saved,
                        failed: { path, error: err instanceof Error ? err.message : 'Network error' },
                        restartRequiredPaths,
                    };
                }
            }
            await refetch();
            return { saved, failed: null, restartRequiredPaths };
        },
        [refetch],
    );

    return { state, loading, error, saveSection, refetch };
}
