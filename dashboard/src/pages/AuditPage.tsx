// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useAudit } from '../hooks/useAudit';
import AuditTable from '../components/AuditTable';
import Pagination from '../components/Pagination';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';

const AUDIT_ACTIONS = [
    { label: 'All Actions', value: undefined },
    { label: 'Cycle Completed', value: 'cycle_completed' },
    { label: 'Cycle Started', value: 'cycle_started' },
    { label: 'Cycle Failed', value: 'cycle_failed' },
    { label: 'Feedback Submitted', value: 'feedback_submitted' },
    { label: 'Post Rescued', value: 'post_rescued' },
    { label: 'Scheduler Paused', value: 'scheduler_paused' },
    { label: 'Scheduler Started', value: 'scheduler_started' },
    { label: 'Anomaly Detected', value: 'anomaly_detected' },
    { label: 'Auth Failure', value: 'api_auth_failure' },
    { label: 'App Startup', value: 'app_startup' },
    { label: 'App Ready', value: 'app_ready' },
];

export default function AuditPage() {
    const { entries, page, setPage, totalPages, actionFilter, changeFilter, expandedIds, toggleExpand, loading, error, refetch } = useAudit();

    return (
        <div>
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Audit Log</h1>
                    <p className="text-sm text-gray-500 mt-1">System event history</p>
                </div>
                <select
                    value={actionFilter ?? ''}
                    onChange={(e) => changeFilter(e.target.value || undefined)}
                    className="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                >
                    {AUDIT_ACTIONS.map((a) => (
                        <option key={a.value ?? 'all'} value={a.value ?? ''}>{a.label}</option>
                    ))}
                </select>
            </div>

            {loading && <LoadingState message="Loading audit log..." />}
            {error && <ErrorMessage message={error} onRetry={refetch} />}
            {!loading && !error && (
                <div className="bg-white rounded-lg border border-gray-200 p-4">
                    <AuditTable entries={entries} expandedIds={expandedIds} onToggleExpand={toggleExpand} />
                    <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
                </div>
            )}
        </div>
    );
}
