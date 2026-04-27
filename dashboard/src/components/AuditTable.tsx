// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AuditEntry } from '../types/api';

const actorColors: Record<string, string> = {
    system: 'bg-blue-100 text-blue-700',
    operator: 'bg-purple-100 text-purple-700',
    guardian: 'bg-yellow-100 text-yellow-700',
    scraper: 'bg-green-100 text-green-700',
};

interface AuditTableProps {
    entries: AuditEntry[];
    expandedIds: Set<number>;
    onToggleExpand: (id: number) => void;
}

export default function AuditTable({ entries, expandedIds, onToggleExpand }: AuditTableProps) {
    if (entries.length === 0) {
        return <p className="text-sm text-gray-400 py-4 text-center">No audit entries found.</p>;
    }

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b border-gray-200 text-left text-xs text-gray-500 uppercase tracking-wider">
                        <th className="pb-2 pr-3 w-8"></th>
                        <th className="pb-2 pr-3">Time</th>
                        <th className="pb-2 pr-3">Actor</th>
                        <th className="pb-2 pr-3">Action</th>
                        <th className="pb-2 pr-3">Target</th>
                        <th className="pb-2">Metadata</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                    {entries.map((entry) => {
                        const expanded = expandedIds.has(entry.id);
                        return (
                            <tr key={entry.id} className="hover:bg-gray-50 group">
                                <td className="py-2 pr-3 w-8">
                                    {entry.metadata ? (
                                        <button onClick={() => onToggleExpand(entry.id)} className="flex items-center justify-center w-full h-full">
                                            {expanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
                                        </button>
                                    ) : null}
                                </td>
                                <td className="py-2 pr-3 text-xs text-gray-400 w-24">{new Date(entry.createdAt).toLocaleString()}</td>
                                <td className="py-2 pr-3 w-24">
                                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${actorColors[entry.actor] ?? 'bg-gray-100 text-gray-700'}`}>
                                        {entry.actor}
                                    </span>
                                </td>
                                <td className="py-2 pr-3 font-mono text-xs flex-1">{entry.action}</td>
                                <td className="py-2 pr-3 text-xs text-gray-500 truncate max-w-[200px]">{entry.target || '—'}</td>
                                <td className="py-2 pr-3 text-sm text-gray-500">
                                    {entry.metadata ? (
                                        <pre className="text-xs bg-gray-50 p-2 rounded border border-gray-100 overflow-x-auto max-w-md">
                                            {JSON.stringify(entry.metadata as any, null, 2)}
                                        </pre>
                                    ) : '—'}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
