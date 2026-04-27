// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, type FormEvent } from 'react';
import { initApiClient } from '../api/client';

const TOKEN_KEY = 'openalter_api_token';

export default function TokenGate({ children }: { children: React.ReactNode }) {
    const [token, setToken] = useState('');
    const [checking, setChecking] = useState(true);
    const [authenticated, setAuthenticated] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Auto-check stored token on mount
    useState(() => {
        const stored = localStorage.getItem(TOKEN_KEY);
        if (stored) {
            verifyToken(stored);
        } else {
            setChecking(false);
        }
    });

    async function verifyToken(t: string) {
        setChecking(true);
        setError(null);
        try {
            const client = initApiClient(t);
            await client.healthCheck();
            localStorage.setItem(TOKEN_KEY, t);
            setAuthenticated(true);
        } catch {
            localStorage.removeItem(TOKEN_KEY);
            setError('Invalid or expired token');
            setAuthenticated(false);
        } finally {
            setChecking(false);
        }
    }

    function handleSubmit(e: FormEvent) {
        e.preventDefault();
        if (token.trim()) verifyToken(token.trim());
    }

    if (checking) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50">
                <div className="animate-pulse text-gray-400 text-lg">Connecting...</div>
            </div>
        );
    }

    if (authenticated) {
        return <>{children}</>;
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-gray-50">
            <div className="bg-white rounded-xl shadow-lg p-8 w-full max-w-md">
                <h1 className="text-2xl font-bold text-gray-900 mb-2">OpenAlter Dashboard</h1>
                <p className="text-gray-500 mb-6">Enter your API token to connect.</p>
                <form onSubmit={handleSubmit} className="space-y-4">
                    <input
                        type="password"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder="Paste API token..."
                        className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition font-mono text-sm"
                        autoFocus
                    />
                    {error && (
                        <p className="text-red-600 text-sm">{error}</p>
                    )}
                    <button
                        type="submit"
                        disabled={!token.trim()}
                        className="w-full py-3 bg-gray-900 text-white rounded-lg font-medium hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed transition"
                    >
                        Connect
                    </button>
                </form>
            </div>
        </div>
    );
}
