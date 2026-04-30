// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { Play, Square, Pause, PlayCircle, RotateCw } from 'lucide-react';
import type { SchedulerStatus } from '../types/api';
import { timeAgo } from '../utils/time';

interface SchedulerControlProps {
    status: SchedulerStatus;
    actionLoading: boolean;
    onStart: () => void;
    onStop: () => void;
    onTrigger: () => void;
    onPause: () => void;
    onResume: () => void;
}

const stateColors: Record<string, string> = {
    idle: 'bg-gray-100 text-gray-700',
    running: 'bg-green-100 text-green-700',
    paused: 'bg-yellow-100 text-yellow-700',
    stopped: 'bg-red-100 text-red-700',
    waiting_for_setup: 'bg-blue-100 text-blue-700',
};

const healthColors: Record<string, string> = {
    healthy: 'bg-green-100 text-green-700',
    degraded: 'bg-yellow-100 text-yellow-700',
    backoff: 'bg-orange-100 text-orange-700',
};

const stateLabels: Record<string, string> = {
    idle: 'idle',
    running: 'running',
    paused: 'paused',
    stopped: 'stopped',
    waiting_for_setup: 'awaiting setup',
};

function formatNextCycle(status: SchedulerStatus): string {
    if (status.nextCycleAt === null) return '—';
    if (status.nextCycleDelayMs !== null && status.nextCycleDelayMs < 1000) return 'now';
    return timeAgo(status.nextCycleAt);
}

export default function SchedulerControl({ status, actionLoading, onStart, onStop, onTrigger, onPause, onResume }: SchedulerControlProps) {
    const btn = 'inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg transition disabled:opacity-40';
    const showHealth = status.state === 'running';
    const isWaitingForSetup = status.state === 'waiting_for_setup';
    const intervalLabel = status.intervalMinutes === 0 ? 'continuous' : `${status.intervalMinutes}m`;

    return (
        <div className="bg-white rounded-lg border border-gray-200 p-5">
            <div className="flex items-center justify-between mb-4">
                <h3 className="font-semibold text-gray-900">Scheduler</h3>
                <div className="flex items-center gap-2">
                    <span className={`text-xs font-medium px-2.5 py-1 rounded-full ${stateColors[status.state] ?? stateColors.idle}`}>
                        {stateLabels[status.state] ?? status.state}
                    </span>
                    {showHealth && status.health !== 'healthy' && (
                        <span className={`text-xs font-medium px-2.5 py-1 rounded-full ${healthColors[status.health]}`}>
                            {status.health}
                        </span>
                    )}
                </div>
            </div>

            {isWaitingForSetup && (
                <div className="mb-4 p-3 rounded-md bg-blue-50 border border-blue-200 text-sm text-blue-900">
                    Connect a platform on the Credentials page to start scraping.
                </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-sm mb-4">
                <div><span className="text-gray-500">Interval:</span> <span className="font-medium">{intervalLabel}</span></div>
                <div><span className="text-gray-500">Cycle timeout:</span> <span className="font-medium">{status.cycleTimeoutMinutes}m</span></div>
                <div><span className="text-gray-500">Total cycles:</span> <span className="font-medium">{status.totalCycles}</span></div>
                <div><span className="text-gray-500">Last cycle:</span> <span className="font-medium">{status.lastCycleAt ? timeAgo(status.lastCycleAt) : 'Never'}</span></div>
                <div><span className="text-gray-500">Last result:</span> <span className="font-medium">{status.lastCycleResult ?? '—'}</span></div>
                <div><span className="text-gray-500">Next cycle:</span> <span className="font-medium">{formatNextCycle(status)}</span></div>
                <div>
                    <span className="text-gray-500">Failures:</span>{' '}
                    <span className={`font-medium ${status.consecutiveFailures > 0 ? 'text-red-600' : ''}`}>{status.consecutiveFailures}</span>
                    {status.health === 'backoff' && status.nextCycleAt !== null && (
                        <span className="text-gray-500"> (retrying {timeAgo(status.nextCycleAt)})</span>
                    )}
                </div>
                <div><span className="text-gray-500">Connected:</span> <span className="font-medium">{status.connectedPlatforms.length === 0 ? 'none' : status.connectedPlatforms.join(', ')}</span></div>
            </div>

            {status.currentCycle && (
                <div className="mb-4 flex items-center gap-2 text-sm text-blue-600">
                    <RotateCw className="w-4 h-4 animate-spin" />
                    Cycle in progress...
                </div>
            )}

            <div className="flex gap-2 flex-wrap">
                {(status.state === 'idle' || status.state === 'stopped') && (
                    <button onClick={onStart} disabled={actionLoading} className={`${btn} bg-green-600 text-white hover:bg-green-700`}>
                        <Play className="w-4 h-4" /> Start
                    </button>
                )}
                {status.state === 'running' && (
                    <>
                        <button onClick={onStop} disabled={actionLoading} className={`${btn} bg-red-600 text-white hover:bg-red-700`}>
                            <Square className="w-4 h-4" /> Stop
                        </button>
                        <button onClick={onPause} disabled={actionLoading} className={`${btn} bg-yellow-500 text-white hover:bg-yellow-600`}>
                            <Pause className="w-4 h-4" /> Pause
                        </button>
                    </>
                )}
                {status.state === 'paused' && (
                    <>
                        <button onClick={onResume} disabled={actionLoading} className={`${btn} bg-green-600 text-white hover:bg-green-700`}>
                            <PlayCircle className="w-4 h-4" /> Resume
                        </button>
                        <button onClick={onStop} disabled={actionLoading} className={`${btn} bg-red-600 text-white hover:bg-red-700`}>
                            <Square className="w-4 h-4" /> Stop
                        </button>
                    </>
                )}
                {status.state !== 'stopped' && status.state !== 'waiting_for_setup' && (
                    <button onClick={onTrigger} disabled={actionLoading || status.currentCycle} className={`${btn} bg-gray-900 text-white hover:bg-gray-800`}>
                        <RotateCw className="w-4 h-4" /> Trigger Now
                    </button>
                )}
            </div>
        </div>
    );
}
