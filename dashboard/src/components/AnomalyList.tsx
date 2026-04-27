// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { ShieldCheck } from 'lucide-react';
import type { AnomalyEntry } from '../types/api';
import { timeAgo } from '../utils/time';

const severityColors: Record<string, string> = {
    high: 'bg-red-100 text-red-700',
    medium: 'bg-yellow-100 text-yellow-700',
    low: 'bg-blue-100 text-blue-700',
};

interface AnomalyListProps {
    anomalies: AnomalyEntry[];
}

export default function AnomalyList({ anomalies }: AnomalyListProps) {
    if (anomalies.length === 0) {
        return (
            <div className="flex items-center gap-2 py-4 justify-center text-sm text-green-600">
                <ShieldCheck className="w-5 h-5" />
                No anomalies detected. ✓
            </div>
        );
    }

    return (
        <div className="space-y-2">
            {anomalies.map((entry) => {
                const severity = (entry.metadata?.severity as string) ?? 'medium';
                const type = (entry.metadata?.type as string) ?? 'unknown';
                const message = (entry.metadata?.message as string) ?? 'Anomaly detected';

                return (
                    <div key={entry.id} className="flex items-start gap-3 p-3 bg-gray-50 rounded-lg">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full mt-0.5 ${severityColors[severity] ?? severityColors.medium}`}>
                            {severity}
                        </span>
                        <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-gray-900">{type}</p>
                            <p className="text-xs text-gray-500 mt-0.5">{message}</p>
                        </div>
                        <span className="text-xs text-gray-400 flex-shrink-0">{timeAgo(entry.created_at)}</span>
                    </div>
                );
            })}
        </div>
    );
}
