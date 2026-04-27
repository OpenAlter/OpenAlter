// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { getApiClient } from '../api/client';
import type { RuntimeMode } from '../api/client';

export function useRuntimeMode() {
    const [mode, setMode] = useState<RuntimeMode | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        getApiClient().getRuntimeMode().then(
            (m) => { if (!cancelled) setMode(m); },
            (err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); },
        );
        return () => { cancelled = true; };
    }, []);

    return { mode, error };
}
