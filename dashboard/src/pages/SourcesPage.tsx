// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import { Users, List, Plus, Trash2, Shield } from 'lucide-react';

interface SourcePriority {
    id: number;
    platform: string;
    source_type: 'account' | 'list';
    source_id: string;
    name: string | null;
    priority: 'high' | 'medium' | 'low' | 'never_filter';
    boost: number;
    created_at: string;
}

const priorityColors: Record<string, string> = {
    high: 'bg-green-100 text-green-800',
    medium: 'bg-gray-100 text-gray-800',
    low: 'bg-yellow-100 text-yellow-800',
    never_filter: 'bg-purple-100 text-purple-800',
};

const priorityLabels: Record<string, string> = {
    high: 'High',
    medium: 'Medium',
    low: 'Low',
    never_filter: 'Always show',
};

export default function SourcesPage() {
    const [sources, setSources] = useState<SourcePriority[]>([]);
    const [loading, setLoading] = useState(true);
    const [showForm, setShowForm] = useState(false);
    const [formData, setFormData] = useState({
        platform: 'twitter',
        source_type: 'account' as 'account' | 'list',
        source_id: '',
        priority: 'high' as 'high' | 'medium' | 'low' | 'never_filter',
        boost: 0.1,
        name: '',
    });

    const fetchSources = useCallback(async () => {
        try {
            const api = getApiClient();
            const res = await api.request<{ sources: SourcePriority[] }>('/api/v1/sources');
            setSources(res.sources);
        } catch {
            /* silent */
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { fetchSources(); }, [fetchSources]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            const api = getApiClient();
            await api.request('/api/v1/sources', {
                method: 'POST',
                body: JSON.stringify({
                    ...formData,
                    name: formData.name || null,
                }),
            });
            setShowForm(false);
            setFormData({ platform: 'twitter', source_type: 'account', source_id: '', priority: 'high', boost: 0.1, name: '' });
            fetchSources();
        } catch {
            /* handle error */
        }
    };

    const handleDelete = async (source: SourcePriority) => {
        if (!confirm(`Remove ${source.source_id}?`)) return;
        try {
            const api = getApiClient();
            await api.request('/api/v1/sources', {
                method: 'DELETE',
                body: JSON.stringify({
                    platform: source.platform,
                    source_type: source.source_type,
                    source_id: source.source_id,
                }),
            });
            fetchSources();
        } catch {
            /* handle error */
        }
    };

    const accounts = sources.filter((s) => s.source_type === 'account');
    const lists = sources.filter((s) => s.source_type === 'list');
    const neverFilter = accounts.filter((s) => s.priority === 'never_filter');
    const priorityAccounts = accounts.filter((s) => s.priority !== 'never_filter');

    if (loading) {
        return (
            <div className="space-y-4">
                <div className="h-8 bg-gray-200 rounded w-1/3 animate-pulse" />
                <div className="h-32 bg-gray-200 rounded animate-pulse" />
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-bold text-gray-900">My sources</h1>
                    <p className="text-sm text-gray-500 mt-1">Manage account and list priorities</p>
                </div>
                <button
                    onClick={() => setShowForm(!showForm)}
                    className="flex items-center gap-2 px-3 py-2 bg-gray-900 text-white text-sm rounded-lg hover:bg-gray-800 transition"
                >
                    <Plus className="w-4 h-4" />
                    Add source
                </button>
            </div>

            {/* Add form */}
            {showForm && (
                <form onSubmit={handleSubmit} className="bg-white rounded-lg border border-gray-200 p-4 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Platform</label>
                            <select
                                value={formData.platform}
                                onChange={(e) => setFormData({ ...formData, platform: e.target.value })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                            >
                                <option value="twitter">Twitter</option>
                                <option value="bluesky">Bluesky</option>
                                <option value="rss">RSS</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Type</label>
                            <select
                                value={formData.source_type}
                                onChange={(e) => setFormData({ ...formData, source_type: e.target.value as 'account' | 'list' })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                            >
                                <option value="account">Account</option>
                                <option value="list">List</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Source ID</label>
                            <input
                                type="text"
                                value={formData.source_id}
                                onChange={(e) => setFormData({ ...formData, source_id: e.target.value })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                                placeholder="@handle or list-id"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Name (optional)</label>
                            <input
                                type="text"
                                value={formData.name}
                                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                                placeholder="Description"
                            />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Priority</label>
                            <select
                                value={formData.priority}
                                onChange={(e) => setFormData({ ...formData, priority: e.target.value as 'high' | 'medium' | 'low' | 'never_filter' })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                            >
                                <option value="high">High</option>
                                <option value="medium">Medium</option>
                                <option value="low">Low</option>
                                <option value="never_filter">Always show</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">Boost (0-1)</label>
                            <input
                                type="number"
                                min="0"
                                max="1"
                                step="0.05"
                                value={formData.boost}
                                onChange={(e) => setFormData({ ...formData, boost: parseFloat(e.target.value) })}
                                className="w-full text-sm border border-gray-300 rounded-md px-2 py-1.5"
                            />
                        </div>
                    </div>
                    <div className="flex gap-2">
                        <button type="submit" className="px-3 py-1.5 bg-gray-900 text-white text-sm rounded-md hover:bg-gray-800">
                            Save
                        </button>
                        <button type="button" onClick={() => setShowForm(false)} className="px-3 py-1.5 text-gray-600 text-sm hover:text-gray-900">
                            Cancel
                        </button>
                    </div>
                </form>
            )}

            {/* Never filter */}
            {neverFilter.length > 0 && (
                <section>
                    <div className="flex items-center gap-2 mb-3">
                        <Shield className="w-4 h-4 text-purple-600" />
                        <h2 className="text-sm font-semibold text-gray-900">Always show ({neverFilter.length})</h2>
                    </div>
                    <div className="space-y-2">
                        {neverFilter.map((s) => (
                            <SourceRow key={`${s.platform}-${s.source_id}`} source={s} onDelete={handleDelete} />
                        ))}
                    </div>
                </section>
            )}

            {/* Priority accounts */}
            <section>
                <div className="flex items-center gap-2 mb-3">
                    <Users className="w-4 h-4 text-blue-600" />
                    <h2 className="text-sm font-semibold text-gray-900">Accounts ({priorityAccounts.length})</h2>
                </div>
                {priorityAccounts.length === 0 ? (
                    <p className="text-sm text-gray-400">No priority accounts</p>
                ) : (
                    <div className="space-y-2">
                        {priorityAccounts.map((s) => (
                            <SourceRow key={`${s.platform}-${s.source_id}`} source={s} onDelete={handleDelete} />
                        ))}
                    </div>
                )}
            </section>

            {/* Lists */}
            <section>
                <div className="flex items-center gap-2 mb-3">
                    <List className="w-4 h-4 text-green-600" />
                    <h2 className="text-sm font-semibold text-gray-900">Lists ({lists.length})</h2>
                </div>
                {lists.length === 0 ? (
                    <p className="text-sm text-gray-400">No lists</p>
                ) : (
                    <div className="space-y-2">
                        {lists.map((s) => (
                            <SourceRow key={`${s.platform}-${s.source_id}`} source={s} onDelete={handleDelete} />
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}

function SourceRow({ source, onDelete }: { source: SourcePriority; onDelete: (s: SourcePriority) => void }) {
    return (
        <div className="flex items-center justify-between bg-white rounded-lg border border-gray-200 px-4 py-3">
            <div className="flex items-center gap-3">
                <div>
                    <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-gray-900">{source.source_id}</span>
                        {source.name && <span className="text-xs text-gray-400">{source.name}</span>}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded">{source.platform}</span>
                        <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${priorityColors[source.priority]}`}>
                            {priorityLabels[source.priority]}
                        </span>
                        {source.boost > 0 && (
                            <span className="text-xs text-blue-600">+{Math.round(source.boost * 100)}%</span>
                        )}
                    </div>
                </div>
            </div>
            <button
                onClick={() => onDelete(source)}
                className="p-1.5 text-gray-400 hover:text-red-600 transition"
                title="Remove"
            >
                <Trash2 className="w-4 h-4" />
            </button>
        </div>
    );
}
