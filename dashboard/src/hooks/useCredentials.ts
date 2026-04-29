// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 — useCredentials Hook
 *
 * Provides credential state and actions for the dashboard.
 * INVARIANT: Never exposes credential values.
 */

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { CredentialSummary } from '../types/api';

interface UseCredentialsResult {
    credentials: CredentialSummary[];
    loading: boolean;
    error: string | null;
    refresh: () => void;
    startReauth: () => Promise<void>;
    addLlmKey: (provider: 'anthropic' | 'openai', key: string) => Promise<void>;
    revoke: (id: string) => Promise<void>;
}

export function useCredentials(): UseCredentialsResult {
    const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await getApiClient().getCredentials();
            setCredentials(data);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load credentials');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { refresh(); }, [refresh]);

    const startReauth = useCallback(async () => {
        // Open the noVNC tab synchronously inside the click handler so the
        // browser treats it as user-initiated (popups after awaits get blocked).
        // We navigate it once the backend confirms websockify is listening —
        // navigating earlier yields ERR_INVALID_HTTP_RESPONSE.
        const vncWindow = window.open('about:blank', '_blank');
        if (vncWindow) {
            vncWindow.document.write(
                `<!DOCTYPE html><html><head><title>Starting Twitter login…</title></head>` +
                `<body style="font-family:system-ui;padding:2rem;text-align:center;color:#444">` +
                `<h2>Starting Twitter login container…</h2>` +
                `<p>Waiting for the noVNC bridge to come up. This usually takes 5–15 seconds.</p>` +
                `</body></html>`,
            );
            vncWindow.document.close();
        }

        try {
            await getApiClient().startTwitterReauth();
        } catch (err) {
            if (vncWindow) vncWindow.close();
            setError(err instanceof Error ? err.message : 'Failed to start re-auth');
            return;
        }

        const POLL_INTERVAL_MS = 500;
        const POLL_DEADLINE = Date.now() + 60_000;
        let navigated = false;

        const poll = async (): Promise<void> => {
            if (vncWindow?.closed) return;

            let status;
            try {
                status = await getApiClient().getTwitterReauthStatus();
            } catch {
                if (Date.now() > POLL_DEADLINE) {
                    if (vncWindow) vncWindow.close();
                    setError('Re-authentication status unavailable');
                    return;
                }
                setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
                return;
            }

            if (status.state === 'ready' && !navigated) {
                navigated = true;
                const vncUrl = `${window.location.protocol}//${window.location.hostname}:${status.noVncPort}/vnc.html?autoconnect=true&resize=scale`;
                if (vncWindow) vncWindow.location.href = vncUrl;
            }

            if (status.state === 'completed') {
                if (vncWindow) vncWindow.close();
                refresh();
                return;
            }

            if (status.state === 'failed') {
                if (vncWindow) vncWindow.close();
                setError(`Re-authentication failed: ${status.error}`);
                return;
            }

            if (Date.now() > POLL_DEADLINE && !navigated) {
                if (vncWindow) vncWindow.close();
                setError('Re-authentication container did not become ready in time');
                return;
            }

            setTimeout(() => { void poll(); }, POLL_INTERVAL_MS);
        };

        void poll();
    }, [refresh]);

    const addLlmKey = useCallback(async (provider: 'anthropic' | 'openai', key: string) => {
        try {
            await getApiClient().addLlmKey(provider, key);
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to add LLM key');
            throw err;
        }
    }, [refresh]);

    const revoke = useCallback(async (id: string) => {
        try {
            await getApiClient().revokeCredential(id);
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to revoke credential');
        }
    }, [refresh]);

    return { credentials, loading, error, refresh, startReauth, addLlmKey, revoke };
}
