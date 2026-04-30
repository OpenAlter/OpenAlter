// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { Server, Database, Cpu, Container, AlertTriangle } from 'lucide-react';
import { useSystem } from '../hooks/useSystem';
import { useScheduler } from '../hooks/useScheduler';
import { useScraperStatus } from '../hooks/useScraperStatus';
import StatusCard from '../components/StatusCard';
import SchedulerControl from '../components/SchedulerControl';
import CycleHistory from '../components/CycleHistory';
import AnomalyList from '../components/AnomalyList';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import CredentialsPanel from '../components/CredentialsPanel';

// ── Scraper Status Panel (Shell 14) ──

function ScraperStatusPanel() {
    const { status, loading, error } = useScraperStatus();

    if (loading) {
        return (
            <div className="bg-white rounded-lg border border-gray-200 p-4">
                <h2 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
                    <Container size={18} /> Scraper
                </h2>
                <p className="text-sm text-gray-400">Loading...</p>
            </div>
        );
    }

    if (error || !status) {
        return (
            <div className="bg-white rounded-lg border border-gray-200 p-4">
                <h2 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
                    <Container size={18} /> Scraper
                </h2>
                <p className="text-sm text-red-500">{error ?? 'No data'}</p>
            </div>
        );
    }

    const sessionColors: Record<string, string> = {
        idle: 'text-gray-500',
        running: 'text-blue-600',
        error: 'text-red-500',
    };

    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4">
            <h2 className="text-lg font-semibold text-gray-900 mb-3 flex items-center gap-2">
                <Container size={18} /> Scraper
            </h2>
            <div className="space-y-2">
                <div className="flex items-center justify-between py-1.5 px-2 border-b border-gray-100">
                    <span className="text-sm text-gray-600">Adapter</span>
                    <span className="text-sm font-medium text-gray-900 capitalize">{status.adapter}</span>
                </div>
                {status.adapter === 'docker' && (
                    <>
                        <div className="flex items-center justify-between py-1.5 px-2 border-b border-gray-100">
                            <span className="text-sm text-gray-600">Docker</span>
                            <span className="text-sm">{status.dockerAvailable ? '✅ Available' : '❌ Not available'}</span>
                        </div>
                        <div className="flex items-center justify-between py-1.5 px-2 border-b border-gray-100">
                            <span className="text-sm text-gray-600">Image</span>
                            <span className="text-sm">{status.imageFound ? '✅ Found' : '❌ Not found'}</span>
                        </div>
                        <div className="flex items-center justify-between py-1.5 px-2 border-b border-gray-100">
                            <span className="text-sm text-gray-600">Session</span>
                            <span className={`text-sm font-medium capitalize ${sessionColors[status.sessionStatus] ?? ''}`}>
                                {status.sessionStatus}
                            </span>
                        </div>
                        {status.lastSessionResult && (
                            <div className="flex items-center justify-between py-1.5 px-2">
                                <span className="text-sm text-gray-600">Last run</span>
                                <span className="text-sm text-gray-900">
                                    {status.lastSessionResult.status} · {status.lastSessionResult.postsReceived} posts
                                </span>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

// ── Main Page ──

export default function SystemPage() {
    const { status, cycles, anomalies, loading, error, refetch } = useSystem();
    const scheduler = useScheduler();

    if (loading) return <LoadingState message="Loading system status..." />;
    if (error) return <ErrorMessage message={error} onRetry={refetch} />;
    if (!status) return <ErrorMessage message="No system data available" />;

    const highSeverityRecent = anomalies.filter((a) => {
        const sev = (a.metadata?.severity as string) ?? 'medium';
        // eslint-disable-next-line react-hooks/purity -- 3-hour window genuinely wants fresh Date.now() per render
        const ageMs = Date.now() - new Date(a.created_at).getTime();
        return sev === 'high' && ageMs < 3 * 60 * 60 * 1000;
    });

    return (
        <div>
            <h1 className="text-2xl font-bold text-gray-900 mb-6">System Status</h1>

            {/* High-severity anomaly banner */}
            {highSeverityRecent.length > 0 && (
                <div className="mb-6 flex items-start gap-3 p-4 bg-red-50 border border-red-200 rounded-lg">
                    <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-red-900">
                            {highSeverityRecent.length} high-severity anomal{highSeverityRecent.length === 1 ? 'y' : 'ies'} in the last 3 hours
                        </p>
                        <p className="text-xs text-red-700 mt-0.5">
                            {(highSeverityRecent[0].metadata?.message as string) ?? highSeverityRecent[0].action}
                        </p>
                    </div>
                </div>
            )}

            {/* Status Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
                <StatusCard
                    title="Ollama"
                    ok={status.ollama.ok}
                    icon={Cpu}
                    details={[
                        status.ollama.version ? `v${status.ollama.version}` : 'Not connected',
                        status.ollama.models ? `${status.ollama.models.length} model(s)` : '',
                    ].filter(Boolean)}
                />
                <StatusCard
                    title="Database"
                    ok={status.database.ok}
                    icon={Database}
                    details={[
                        `${status.database.postCount} posts`,
                        `${status.database.feedbackCount} feedback`,
                        `${status.database.cycleCount} cycles`,
                    ]}
                />
                <StatusCard
                    title="Scraper"
                    ok={status.scraper.ok}
                    icon={Server}
                    details={[`Adapter: ${status.scraper.adapter}`]}
                />
            </div>

            {/* Scheduler */}
            <div className="mb-8">
                {scheduler.status && (
                    <SchedulerControl
                        status={scheduler.status}
                        actionLoading={scheduler.actionLoading}
                        onStart={scheduler.start}
                        onStop={scheduler.stop}
                        onTrigger={scheduler.trigger}
                        onPause={scheduler.pause}
                        onResume={scheduler.resume}
                    />
                )}
                {scheduler.error && <p className="text-red-500 text-sm mt-2">{scheduler.error}</p>}
            </div>

            {/* Credentials (Shell 12) */}
            <div className="mb-8">
                <CredentialsPanel />
            </div>

            {/* Scraper Status Detail (Shell 14) */}
            <div className="mb-8">
                <ScraperStatusPanel />
            </div>

            {/* Cycle History */}
            <div className="mb-8">
                <h2 className="text-lg font-semibold text-gray-900 mb-3">Cycle History</h2>
                <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <CycleHistory cycles={cycles} />
                </div>
            </div>

            {/* Anomalies */}
            <div>
                <h2 className="text-lg font-semibold text-gray-900 mb-3">Anomalies</h2>
                <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <AnomalyList anomalies={anomalies} />
                </div>
            </div>
        </div>
    );
}

