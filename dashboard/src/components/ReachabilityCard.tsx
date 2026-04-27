// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import { Activity, CheckCircle2, XCircle, Loader2, RefreshCw } from 'lucide-react';
import { getApiClient } from '../api/client';
import type { MobileSelfCheckResult } from '../api/client';

function reasonCopy(reason: string): string {
    switch (reason) {
        case 'timeout':       return 'Timed out — server not reachable at this address.';
        case 'connect_error': return 'Connection refused — nothing is listening on this address.';
        case 'http_error':    return 'Server responded, but not with a healthy status.';
        case 'mobile_disabled': return 'Mobile bridge is disabled — enable it above to test.';
        default:              return 'Unknown error.';
    }
}

export default function ReachabilityCard({ mobileEnabled }: { mobileEnabled: boolean }) {
    const [result, setResult] = useState<MobileSelfCheckResult | null>(null);
    const [loading, setLoading] = useState(false);

    const check = useCallback(async () => {
        setLoading(true);
        try {
            setResult(await getApiClient().mobileSelfCheck());
        } catch (err) {
            setResult({
                ok: false,
                reason: 'connect_error',
                error: err instanceof Error ? err.message : 'Unknown error',
            });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (mobileEnabled) void check();
    }, [mobileEnabled, check]);

    const showBadge = (() => {
        if (loading && !result) return { icon: <Loader2 className="w-5 h-5 animate-spin text-gray-500" />, label: 'Checking…', color: 'text-gray-500' };
        if (!result) return { icon: <Activity className="w-5 h-5 text-gray-400" />, label: 'Not checked', color: 'text-gray-500' };
        if (result.ok) return { icon: <CheckCircle2 className="w-5 h-5 text-emerald-600" />, label: 'Reachable', color: 'text-emerald-700' };
        return { icon: <XCircle className="w-5 h-5 text-red-600" />, label: 'Unreachable', color: 'text-red-700' };
    })();

    return (
        <div className="bg-white border border-gray-200 rounded-lg">
            <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                    <Activity className="w-5 h-5 text-gray-500" /> Reachability
                </h2>
                <button
                    onClick={() => { void check(); }}
                    disabled={loading || !mobileEnabled}
                    className="inline-flex items-center gap-1 px-3 py-1.5 border border-gray-300 rounded text-sm bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40"
                >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                    Check now
                </button>
            </div>

            <div className="p-4">
                {!mobileEnabled ? (
                    <p className="text-sm text-gray-500">
                        Enable the mobile bridge above to test reachability.
                    </p>
                ) : (
                    <div className="flex items-start gap-3">
                        <div className="mt-0.5">{showBadge.icon}</div>
                        <div className="flex-1">
                            <div className={`text-sm font-medium ${showBadge.color}`}>{showBadge.label}</div>
                            {result?.ok && (
                                <div className="text-xs text-gray-600 mt-0.5">
                                    <code className="bg-gray-100 px-1 rounded">{result.address}</code>
                                    {' · '}
                                    {result.latencyMs} ms
                                </div>
                            )}
                            {result && !result.ok && result.reason !== 'mobile_disabled' && (
                                <>
                                    <div className="text-xs text-gray-600 mt-0.5">
                                        {result.address && (
                                            <>
                                                <code className="bg-gray-100 px-1 rounded">{result.address}</code>
                                                {' · '}
                                            </>
                                        )}
                                        {reasonCopy(result.reason)}
                                    </div>
                                    {result.error && (
                                        <div className="text-xs text-gray-400 mt-1 font-mono">{result.error}</div>
                                    )}
                                </>
                            )}
                            {result?.probedAt && (
                                <div className="text-xs text-gray-400 mt-1">
                                    Last checked {new Date(result.probedAt).toLocaleTimeString()}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {mobileEnabled && result?.ok && (
                    <p className="text-xs text-gray-500 mt-3 border-t border-gray-100 pt-3">
                        Your phone on the same tailnet will reach the bridge at this address.
                        If pairing fails, the phone isn't on the tailnet or the ACL is blocking it.
                    </p>
                )}
                {mobileEnabled && result && !result.ok && result.reason !== 'mobile_disabled' && (
                    <p className="text-xs text-gray-500 mt-3 border-t border-gray-100 pt-3">
                        The mobile listener isn't answering at the configured address. Double-check
                        that the IP matches <code className="bg-gray-100 px-1 rounded">tailscale ip -4</code>,
                        save, and restart the server.
                    </p>
                )}
            </div>
        </div>
    );
}
