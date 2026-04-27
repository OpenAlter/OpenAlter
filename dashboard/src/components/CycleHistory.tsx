// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import type { CycleHistoryEntry } from '../types/api';
import { timeAgo } from '../utils/time';

function formatDuration(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m ${s % 60}s`;
}

interface CycleHistoryProps {
    cycles: CycleHistoryEntry[];
}

export default function CycleHistory({ cycles }: CycleHistoryProps) {
    if (cycles.length === 0) {
        return <p className="text-sm text-gray-400 py-4 text-center">No cycle history yet.</p>;
    }

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b border-gray-200 text-left text-xs text-gray-500 uppercase tracking-wider">
                        <th className="pb-2 pr-3">Cycle</th>
                        <th className="pb-2 pr-3">Scraped</th>
                        <th className="pb-2 pr-3">Shown</th>
                        <th className="pb-2 pr-3">Filtered</th>
                        <th className="pb-2 pr-3">L2 Conf</th>
                        <th className="pb-2 pr-3">L3 Rel</th>
                        <th className="pb-2 pr-3">Duration</th>
                        <th className="pb-2">Time</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                    {cycles.map((c) => (
                        <tr key={c.cycleId} className="hover:bg-gray-50">
                            <td className="py-2 pr-3 font-mono text-xs text-gray-500">{c.cycleId.slice(0, 12)}</td>
                            <td className="py-2 pr-3">{c.totalScraped}</td>
                            <td className="py-2 pr-3 text-green-600 font-medium">{c.finalShown}</td>
                            <td className="py-2 pr-3 text-red-500">{c.totalScraped - c.finalShown}</td>
                            <td className="py-2 pr-3">{c.l2AvgConfidence !== null ? `${Math.round(c.l2AvgConfidence * 100)}%` : '—'}</td>
                            <td className="py-2 pr-3">{c.l3AvgRelevance !== null ? `${Math.round(c.l3AvgRelevance * 100)}%` : '—'}</td>
                            <td className="py-2 pr-3 font-mono text-xs">{formatDuration(c.processingTimeMs)}</td>
                            <td className="py-2 text-gray-400 text-xs">{timeAgo(c.createdAt)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
