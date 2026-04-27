// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect } from 'react';
import { ShieldCheck, ShieldAlert, Loader2, ChevronDown, ChevronRight } from 'lucide-react';
import { getApiClient } from '../api/client';
import type { ValuesStatus, ValuesCategory } from '../types/api';

const CATEGORY_LABELS: Record<ValuesCategory, string> = {
    epistemic: 'Epistemic',
    deliberative: 'Deliberative',
    ethical_boundaries: 'Ethical boundaries',
    communication: 'Communication',
};

const CATEGORY_ORDER: ValuesCategory[] = [
    'epistemic',
    'deliberative',
    'ethical_boundaries',
    'communication',
];

function WarningsBlock({ warnings }: { warnings: string[] }) {
    if (warnings.length === 0) return null;
    return (
        <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3">
            <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                <div className="min-w-0">
                    <h4 className="text-xs font-semibold text-amber-900">
                        Configured values were rejected
                    </h4>
                    <ul className="mt-1 space-y-0.5 text-[11px] text-amber-800 list-disc list-inside">
                        {warnings.map((w, i) => (
                            <li key={i} className="break-words">{w}</li>
                        ))}
                    </ul>
                </div>
            </div>
        </div>
    );
}

export default function ValuesStatusWidget() {
    const [status, setStatus] = useState<ValuesStatus | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);

    useEffect(() => {
        let mounted = true;

        const fetchStatus = async () => {
            try {
                const apiClient = getApiClient();
                const data = await apiClient.getValuesStatus();
                if (mounted) {
                    setStatus(data);
                    setError(null);
                }
            } catch (err) {
                if (mounted) {
                    setError(err instanceof Error ? err.message : 'Failed to load values status');
                }
            } finally {
                if (mounted) {
                    setLoading(false);
                }
            }
        };

        fetchStatus();

        return () => {
            mounted = false;
        };
    }, []);

    if (loading) {
        return (
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 mb-6 flex items-center justify-center min-h-[100px]">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
            </div>
        );
    }

    if (error || !status) {
        return (
            <div className="bg-red-50 rounded-xl border border-red-200 p-4 mb-6 flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-red-500 mt-0.5 shrink-0" />
                <div>
                    <h3 className="text-sm font-semibold text-red-800">Values Engine Offline</h3>
                    <p className="text-xs text-red-600 mt-1">{error || 'Unknown error'}</p>
                </div>
            </div>
        );
    }

    // lastError: v1 is always null (cache is write-once at startup).
    // If a future reload path populates it, render as a red error block above the warnings block.

    if (!status.active) {
        return (
            <div className="bg-gray-50 rounded-xl border border-gray-200 p-4 mb-6">
                <div className="flex items-start gap-3">
                    <ShieldAlert className="w-5 h-5 text-gray-400 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-gray-700">Values Engine Inactive</h3>
                        <p className="text-xs text-gray-500 mt-1">
                            The Values Engine injects your ethical and epistemic commitments into L2/L3 pipeline evaluation. None are configured yet.
                        </p>
                        <p className="text-xs text-gray-500 mt-2">
                            Configure on the Settings page under Identity (or edit <code className="bg-gray-100 px-1 py-0.5 rounded text-[11px]">config/operator.yaml</code>), then restart the server.
                            {' '}See <code className="bg-gray-100 px-1 py-0.5 rounded text-[11px]">docs/values.md</code> in your repo for category guidance.
                        </p>
                    </div>
                </div>
                <WarningsBlock warnings={status.warnings} />
            </div>
        );
    }

    const totalValues = CATEGORY_ORDER.reduce(
        (sum, cat) => sum + status.counts[cat],
        0,
    );

    const categoryChips: { cat: ValuesCategory; count: number }[] = CATEGORY_ORDER
        .map(cat => ({ cat, count: status.counts[cat] }))
        .filter(x => x.count > 0);

    return (
        <div className="bg-indigo-50 rounded-xl border border-indigo-100 p-4 mb-6">
            <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
                <div className="flex items-start sm:items-center gap-3">
                    <div className="bg-indigo-100 p-2 rounded-lg shrink-0">
                        <ShieldCheck className="w-5 h-5 text-indigo-600" />
                    </div>
                    <div>
                        <h3 className="text-sm font-semibold text-indigo-900 flex items-center gap-2">
                            Values Engine Active
                            <span className="bg-indigo-200 text-indigo-700 text-[10px] font-bold px-1.5 py-0.5 rounded uppercase tracking-wider">
                                {status.categories.length} Categories
                            </span>
                        </h3>
                        <p className="text-xs text-indigo-700 mt-1">
                            Pipeline is injecting {totalValues} compiled values into L2/L3 evaluation.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap gap-2 text-[11px] font-medium text-indigo-600 ml-11 sm:ml-0">
                    {categoryChips.map(({ cat, count }, i) => (
                        <span key={cat} className="flex items-center gap-2">
                            {i > 0 && <span className="text-indigo-300">•</span>}
                            <span>{CATEGORY_LABELS[cat]}: {count}</span>
                        </span>
                    ))}
                </div>
            </div>

            <button
                type="button"
                onClick={() => setExpanded(v => !v)}
                className="mt-3 flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900"
                aria-expanded={expanded}
            >
                {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                {expanded ? 'Hide configured values' : 'View configured values'}
            </button>

            {expanded && (
                <div className="mt-3 space-y-3 pl-4 border-l-2 border-indigo-200">
                    {CATEGORY_ORDER.filter(cat => status.counts[cat] > 0).map(cat => (
                        <div key={cat}>
                            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-indigo-800">
                                {CATEGORY_LABELS[cat]}
                            </h4>
                            <ul className="mt-1 space-y-0.5 text-xs text-indigo-900 list-disc list-inside">
                                {status.values[cat].map((v, i) => (
                                    <li key={i} className="break-words">{v}</li>
                                ))}
                            </ul>
                        </div>
                    ))}
                    <p className="text-[11px] text-indigo-600 italic pt-1">
                        Edit on the Settings page under Identity (or in config/operator.yaml). Changes require a server restart.
                    </p>
                </div>
            )}

            <WarningsBlock warnings={status.warnings} />
        </div>
    );
}
