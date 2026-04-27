// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { ShieldOff, Filter } from 'lucide-react';
import { useQuarantine } from '../hooks/useQuarantine';
import QuarantineCard from '../components/QuarantineCard';
import Pagination from '../components/Pagination';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';

export default function QuarantinePage() {
    const { posts, page, setPage, totalPages, total, tab, changeTab, stats, loading, error, refetch } = useQuarantine();

    return (
        <div>
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Quarantine</h1>
                    <p className="text-sm text-gray-500 mt-1">Posts filtered by the pipeline</p>
                </div>
            </div>

            {/* Stats Bar */}
            {stats && stats.total > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
                    <div className="bg-white rounded-lg border border-gray-200 p-3">
                        <p className="text-xs text-gray-500 uppercase tracking-wide">Total</p>
                        <p className="text-xl font-bold text-gray-900">{stats.total}</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-3">
                        <p className="text-xs text-gray-500 uppercase tracking-wide">L1</p>
                        <p className="text-xl font-bold text-gray-500">{stats.by_level.L1 ?? 0}</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-3">
                        <p className="text-xs text-gray-500 uppercase tracking-wide">L2</p>
                        <p className="text-xl font-bold text-orange-600">{stats.by_level.L2 ?? 0}</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-3">
                        <p className="text-xs text-gray-500 uppercase tracking-wide">L3</p>
                        <p className="text-xl font-bold text-red-600">{stats.by_level.L3 ?? 0}</p>
                    </div>
                </div>
            )}

            {/* Tabs */}
            <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5 mb-6 w-fit">
                <button
                    onClick={() => changeTab('review')}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm rounded-md transition ${tab === 'review' ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-700'
                        }`}
                >
                    <ShieldOff className="w-4 h-4" />
                    K posouzení
                    {tab === 'review' && total > 0 && <span className="text-xs text-gray-400 ml-1">({total})</span>}
                </button>
                <button
                    onClick={() => changeTab('technical')}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm rounded-md transition ${tab === 'technical' ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-700'
                        }`}
                >
                    <Filter className="w-4 h-4" />
                    Technický
                    {tab === 'technical' && total > 0 && <span className="text-xs text-gray-400 ml-1">({total})</span>}
                </button>
            </div>

            {/* Content */}
            {loading && <LoadingState message="Loading quarantine..." />}
            {error && <ErrorMessage message={error} onRetry={refetch} />}
            {!loading && !error && posts.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                    <ShieldOff className="w-12 h-12 text-gray-300 mb-3" />
                    <p className="text-gray-500 font-medium">
                        {tab === 'review' ? 'No posts filtered by AI analysis.' : 'No posts caught by technical filters.'}
                    </p>
                </div>
            )}
            {!loading && !error && posts.length > 0 && (
                <>
                    <div className="space-y-3">
                        {posts.map((post) => (
                            <QuarantineCard key={post.id} post={post} onRescued={refetch} />
                        ))}
                    </div>
                    <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
                </>
            )}
        </div>
    );
}
