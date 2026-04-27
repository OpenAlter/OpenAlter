// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 — Credentials Panel Component
 *
 * Displays credential status overview with actions.
 * INVARIANT: NEVER displays credential values — not even masked.
 * Only: type label, status icon, associated_handle, last_used relative time.
 *
 * "Add LLM Key" opens modal with <input type="password">.
 * Key value sent as JSON POST body — NEVER in URL or query string.
 */

import { useState } from 'react';
import { KeyRound, RefreshCw } from 'lucide-react';
import { useCredentials } from '../hooks/useCredentials';
import type { CredentialSummary } from '../types/api';

// ── Status helpers ──

function statusIcon(status: string): string {
    switch (status) {
        case 'active': return '✅';
        case 'expired': return '⚠️';
        default: return '❌';
    }
}

function statusLabel(status: string): string {
    switch (status) {
        case 'active': return 'Active';
        case 'expired': return 'Expired';
        default: return 'Not configured';
    }
}

function typeLabel(type: string): string {
    switch (type) {
        case 'twitter_session': return 'Twitter';
        case 'llm_anthropic': return 'Anthropic';
        case 'llm_openai': return 'OpenAI';
        case 'proxy_http': return 'Proxy';
        default: return type;
    }
}

function relativeTime(dateStr?: string): string {
    if (!dateStr) return 'Never';
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
}

// ── Credential Row ──

function CredentialRow({ cred, onRevoke }: { cred: CredentialSummary; onRevoke: (id: string) => void }) {
    return (
        <div className="flex items-center justify-between py-2 px-3 border-b border-gray-100 last:border-0">
            <div className="flex items-center gap-3">
                <span className="text-lg">{statusIcon(cred.status)}</span>
                <div>
                    <span className="font-medium text-gray-900">{typeLabel(cred.type)}</span>
                    {cred.associated_handle && (
                        <span className="ml-2 text-sm text-gray-500">{cred.associated_handle}</span>
                    )}
                </div>
            </div>
            <div className="flex items-center gap-3">
                <span className="text-xs text-gray-400">{statusLabel(cred.status)}</span>
                <span className="text-xs text-gray-400">{relativeTime(cred.last_used)}</span>
                {cred.status === 'active' && (
                    <button
                        onClick={() => onRevoke(cred.id)}
                        className="text-xs text-red-500 hover:text-red-700"
                        title="Revoke credential"
                    >
                        Revoke
                    </button>
                )}
            </div>
        </div>
    );
}

// ── Add LLM Key Modal ──

function AddLlmKeyModal({ onSubmit, onClose }: {
    onSubmit: (provider: 'anthropic' | 'openai', key: string) => Promise<void>;
    onClose: () => void;
}) {
    const [provider, setProvider] = useState<'anthropic' | 'openai'>('anthropic');
    const [key, setKey] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [err, setErr] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!key.trim()) return;
        setSubmitting(true);
        setErr(null);
        try {
            await onSubmit(provider, key);
            onClose();
        } catch (error) {
            setErr(error instanceof Error ? error.message : 'Failed');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md">
                <h3 className="text-lg font-semibold mb-4">Add LLM API Key</h3>
                <form onSubmit={handleSubmit}>
                    <div className="mb-4">
                        <label className="block text-sm font-medium text-gray-700 mb-1">Provider</label>
                        <select
                            value={provider}
                            onChange={(e) => setProvider(e.target.value as 'anthropic' | 'openai')}
                            className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                        >
                            <option value="anthropic">Anthropic</option>
                            <option value="openai">OpenAI</option>
                        </select>
                    </div>
                    <div className="mb-4">
                        <label className="block text-sm font-medium text-gray-700 mb-1">API Key</label>
                        <input
                            type="password"
                            value={key}
                            onChange={(e) => setKey(e.target.value)}
                            placeholder="sk-..."
                            className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                            autoComplete="off"
                        />
                    </div>
                    {err && <p className="text-red-500 text-sm mb-3">{err}</p>}
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={submitting || !key.trim()}
                            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50"
                        >
                            {submitting ? 'Saving...' : 'Save'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// ── Main Panel ──

export default function CredentialsPanel() {
    const { credentials, loading, error, startReauth, addLlmKey, revoke } = useCredentials();
    const [showModal, setShowModal] = useState(false);

    if (loading) {
        return (
            <div className="bg-white rounded-lg border border-gray-200 p-4">
                <h2 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
                    <KeyRound size={18} /> Credentials
                </h2>
                <p className="text-sm text-gray-400">Loading...</p>
            </div>
        );
    }

    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4">
            <h2 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
                <KeyRound size={18} /> Credentials
            </h2>

            {error && <p className="text-red-500 text-sm mb-3">{error}</p>}

            {credentials.length === 0 ? (
                <p className="text-sm text-gray-400">No credentials configured</p>
            ) : (
                <div className="mb-3">
                    {credentials.map((cred) => (
                        <CredentialRow key={cred.id} cred={cred} onRevoke={revoke} />
                    ))}
                </div>
            )}

            <div className="flex gap-2 mt-3">
                <button
                    onClick={startReauth}
                    className="flex items-center gap-1 px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded-md text-gray-700"
                >
                    <RefreshCw size={14} /> Re-authenticate Twitter
                </button>
                <button
                    onClick={() => setShowModal(true)}
                    className="flex items-center gap-1 px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded-md text-gray-700"
                >
                    <KeyRound size={14} /> Add LLM Key
                </button>
            </div>

            {showModal && (
                <AddLlmKeyModal
                    onSubmit={addLlmKey}
                    onClose={() => setShowModal(false)}
                />
            )}
        </div>
    );
}
