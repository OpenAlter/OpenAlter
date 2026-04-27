// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 — useScraperStatus Hook
 *
 * Provides scraper status from GET /api/v1/scraper/status.
 * Polls every 10 seconds.
 */

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';

export interface ScraperStatusData {
    adapter: 'docker' | 'file' | 'stdin';
    dockerAvailable: boolean;
    imageFound: boolean;
    sessionStatus: 'idle' | 'running' | 'error';
    lastSessionResult?: {
        status: string;
        postsReceived: number;
        credentialExpired: boolean;
        error?: string;
    };
}

interface UseScraperStatusResult {
    status: ScraperStatusData | null;
    loading: boolean;
    error: string | null;
    refresh: () => void;
}

export function useScraperStatus(): UseScraperStatusResult {
    const [status, setStatus] = useState<ScraperStatusData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        try {
            const data = await getApiClient().getScraperStatus();
            setStatus(data);
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load scraper status');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
        const interval = setInterval(refresh, 10_000);
        return () => clearInterval(interval);
    }, [refresh]);

    return { status, loading, error, refresh };
}
