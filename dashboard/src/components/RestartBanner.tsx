// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { AlertTriangle, RotateCw, X } from 'lucide-react';
import { useRestartPending } from './RestartPendingContext';
import { useRuntimeMode } from '../hooks/useRuntimeMode';
import { useRestartFlow } from '../hooks/useRestartFlow';

export default function RestartBanner() {
    const { paths, clear } = useRestartPending();
    const { mode } = useRuntimeMode();
    const { state, errorMessage, start } = useRestartFlow({
        onDone: () => {
            clear();
            window.location.reload();
        },
    });
    const [confirming, setConfirming] = useState(false);

    if (paths.length === 0) return null;

    const canRestart = mode?.canRestart === true;
    const busy = state === 'restarting';

    const tooltip =
        mode?.canRestart === false
            ? mode.reason
            : !mode
            ? 'Loading runtime mode…'
            : '';

    return (
        <div className="sticky top-0 z-40 bg-amber-900/90 border-b border-amber-700 text-amber-50 px-4 py-3 backdrop-blur">
            {busy ? (
                <div className="max-w-5xl mx-auto flex items-center gap-3">
                    <RotateCw className="w-5 h-5 animate-spin" />
                    <div className="flex-1 text-sm">
                        Waiting for server to come back online…
                    </div>
                </div>
            ) : (
                <div className="max-w-5xl mx-auto flex items-center gap-3">
                    <AlertTriangle className="w-5 h-5 flex-shrink-0" />
                    <div className="flex-1 text-sm">
                        <span className="font-medium">Restart required to apply:</span>{' '}
                        <span className="text-amber-200">{paths.join(', ')}</span>
                        {errorMessage && (
                            <div className="text-xs text-amber-200 mt-1">{errorMessage}</div>
                        )}
                    </div>
                    {confirming ? (
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => { void start(); setConfirming(false); }}
                                disabled={!canRestart}
                                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed rounded text-sm font-medium"
                            >
                                Confirm restart
                            </button>
                            <button
                                onClick={() => setConfirming(false)}
                                className="p-1.5 hover:bg-amber-800 rounded"
                                aria-label="Cancel"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                    ) : (
                        <button
                            onClick={() => setConfirming(true)}
                            disabled={!canRestart}
                            title={tooltip}
                            className="px-3 py-1.5 bg-amber-700 hover:bg-amber-600 disabled:opacity-40 disabled:cursor-not-allowed rounded text-sm font-medium flex items-center gap-2"
                        >
                            <RotateCw className="w-4 h-4" />
                            Restart server
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
