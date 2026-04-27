// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { useOutbound } from '../hooks/useOutbound';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';

/** Compute SHA-256 hash using Web Crypto API */
async function computeHash(text: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

/** Parse filter_report JSON safely */
function parseFilterReport(json: string | null): { piiDetected?: boolean; boundaryResult?: string } | null {
    if (!json) return null;
    try {
        const report = JSON.parse(json);
        return {
            piiDetected: report?.pii?.piiDetected ?? report?.pii?.detected ?? false,
            boundaryResult: report?.boundary?.result ?? 'pass',
        };
    } catch {
        return null;
    }
}

export default function OutboundPage() {
    const { pending, status, loading, error, approve, edit, discard, killSwitch } = useOutbound();
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editText, setEditText] = useState('');
    const [actionError, setActionError] = useState<string | null>(null);
    const [actionLoading, setActionLoading] = useState<number | null>(null);

    const handleApprove = async (entry: { id: number; final_text: string | null; proposed_text: string }) => {
        setActionError(null);
        setActionLoading(entry.id);
        try {
            const currentText = entry.final_text ?? entry.proposed_text;
            const hash = await computeHash(currentText);
            await approve(entry.id, hash);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Chyba při odesílání');
        } finally {
            setActionLoading(null);
        }
    };

    const handleEdit = async (id: number) => {
        setActionError(null);
        setActionLoading(id);
        try {
            const result = await edit(id, editText);
            if (result.boundary_blocked) {
                setActionError('Text byl zablokován z důvodu porušení hranic.');
            }
            setEditingId(null);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Chyba při úpravě');
        } finally {
            setActionLoading(null);
        }
    };

    const handleDiscard = async (id: number) => {
        setActionError(null);
        setActionLoading(id);
        try {
            await discard(id);
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Chyba');
        } finally {
            setActionLoading(null);
        }
    };

    const handleKillSwitch = async () => {
        if (!window.confirm('Opravdu zastavit všechny odpovědi? Tato akce zahodí všechny čekající návrhy.')) return;
        setActionError(null);
        try {
            await killSwitch();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Chyba');
        }
    };

    if (loading) return <LoadingState />;
    if (error) return <ErrorMessage message={error} />;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-gray-100">Navržené odpovědi</h1>
                    <p className="text-sm text-gray-400 mt-1">
                        Dnes: {status?.daily_count ?? 0}/{status?.daily_limit ?? 0}
                        {status?.kill_switch_active && (
                            <span className="ml-2 text-red-400 font-semibold">⛔ ZASTAVENO</span>
                        )}
                    </p>
                </div>
                <button
                    onClick={handleKillSwitch}
                    disabled={status?.kill_switch_active}
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition"
                >
                    ⛔ Zastavit vše
                </button>
            </div>

            {actionError && (
                <div className="bg-red-900/30 border border-red-700 text-red-300 px-4 py-3 rounded-lg text-sm">
                    {actionError}
                </div>
            )}

            {/* Empty state */}
            {pending.length === 0 && (
                <div className="bg-gray-800/50 border border-gray-700 rounded-xl p-8 text-center">
                    <p className="text-gray-400">
                        Žádné navržené odpovědi. Pipeline generuje návrhy automaticky
                        pro posty s vysokou relevancí, pokud je engagement zapnutý.
                    </p>
                </div>
            )}

            {/* Pending entries */}
            <div className="space-y-4">
                {pending.map((entry) => {
                    const filter = parseFilterReport(entry.filter_report);
                    const currentText = entry.final_text ?? entry.proposed_text;
                    const isEditing = editingId === entry.id;
                    const isLoading = actionLoading === entry.id;

                    return (
                        <div
                            key={entry.id}
                            className="bg-gray-800 border border-gray-700 rounded-xl p-5 space-y-3"
                        >
                            {/* Post info header */}
                            <div className="flex items-center justify-between">
                                <div className="text-sm">
                                    <span className="text-gray-400">Post: </span>
                                    <span className="text-gray-200 font-mono">{entry.target_post_id}</span>
                                    {entry.viewpoint_topic && (
                                        <span className="ml-3 text-gray-500">• {entry.viewpoint_topic}</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2 text-xs">
                                    {entry.confidence != null && (
                                        <span className="bg-blue-900/40 text-blue-300 px-2 py-0.5 rounded">
                                            relevance: {entry.confidence.toFixed(2)}
                                        </span>
                                    )}
                                    <span className={`px-2 py-0.5 rounded ${
                                        entry.status === 'pending' ? 'bg-yellow-900/40 text-yellow-300' :
                                        entry.status === 'sent' ? 'bg-green-900/40 text-green-300' :
                                        entry.status === 'failed' ? 'bg-red-900/40 text-red-300' :
                                        'bg-gray-700 text-gray-400'
                                    }`}>
                                        {entry.status}
                                    </span>
                                </div>
                            </div>

                            {/* Proposed text */}
                            <div className="border-t border-gray-700 pt-3">
                                <p className="text-xs text-gray-500 mb-1">Navržený text:</p>
                                {isEditing ? (
                                    <div className="space-y-2">
                                        <textarea
                                            value={editText}
                                            onChange={(e) => setEditText(e.target.value)}
                                            maxLength={280}
                                            rows={3}
                                            className="w-full bg-gray-900 border border-gray-600 rounded-lg p-3 text-gray-200 text-sm resize-none focus:border-blue-500 focus:outline-none"
                                        />
                                        <div className="flex items-center gap-2">
                                            <span className="text-xs text-gray-500">{editText.length}/280</span>
                                            <button
                                                onClick={() => handleEdit(entry.id)}
                                                disabled={isLoading || editText.length === 0}
                                                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 text-white text-xs rounded-lg transition"
                                            >
                                                Uložit
                                            </button>
                                            <button
                                                onClick={() => setEditingId(null)}
                                                className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-gray-300 text-xs rounded-lg transition"
                                            >
                                                Zrušit
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <p className="text-gray-200 text-sm bg-gray-900/50 rounded-lg p-3 italic">
                                        &ldquo;{currentText}&rdquo;
                                    </p>
                                )}
                            </div>

                            {/* Filter status */}
                            {filter && (
                                <div className="flex items-center gap-4 text-xs">
                                    <span className={filter.piiDetected ? 'text-yellow-400' : 'text-green-400'}>
                                        {filter.piiDetected ? '⚠️ PII scrubbed' : '✅ PII clean'}
                                    </span>
                                    <span className={filter.boundaryResult === 'block' ? 'text-red-400' : 'text-green-400'}>
                                        {filter.boundaryResult === 'block' ? '❌ Boundary blocked' : '✅ Boundaries OK'}
                                    </span>
                                </div>
                            )}

                            {/* Actions */}
                            {entry.status === 'pending' && !isEditing && (
                                <div className="flex items-center gap-2 border-t border-gray-700 pt-3">
                                    <button
                                        onClick={() => handleApprove(entry)}
                                        disabled={isLoading || status?.kill_switch_active || filter?.boundaryResult === 'block'}
                                        className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-medium rounded-lg transition"
                                    >
                                        {isLoading ? '...' : '✅ Odeslat'}
                                    </button>
                                    <button
                                        onClick={() => { setEditingId(entry.id); setEditText(currentText); }}
                                        disabled={isLoading}
                                        className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-gray-200 text-sm rounded-lg transition"
                                    >
                                        ✏️ Upravit
                                    </button>
                                    <button
                                        onClick={() => handleDiscard(entry.id)}
                                        disabled={isLoading}
                                        className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-gray-400 text-sm rounded-lg transition"
                                    >
                                        🗑️ Zahodit
                                    </button>
                                </div>
                            )}

                            {/* Error message for failed entries */}
                            {entry.error_message && (
                                <p className="text-xs text-red-400 mt-1">Chyba: {entry.error_message}</p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
