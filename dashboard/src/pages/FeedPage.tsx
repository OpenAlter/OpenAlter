// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { Inbox } from 'lucide-react';
import { useFeed } from '../hooks/useFeed';
import PostCard from '../components/PostCard';
import Pagination from '../components/Pagination';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import LearningProgress from '../components/LearningProgress';
import ValuesStatusWidget from '../components/ValuesStatusWidget';
import GettingStartedPanel from '../components/GettingStartedPanel';

export default function FeedPage() {
    const { posts, page, setPage, totalPages, sort, setSort, loading, error, refetch } = useFeed();

    return (
        <div>
            {/* Shell 15 M1: Getting Started — hidden when setup complete */}
            <GettingStartedPanel />
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Feed</h1>
                    <p className="text-sm text-gray-500 mt-1">Posts that passed the pipeline</p>
                </div>
                <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5">
                    <button
                        onClick={() => setSort('relevance')}
                        className={`px-3 py-1.5 text-sm rounded-md transition ${sort === 'relevance' ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-700'
                            }`}
                    >
                        Relevance
                    </button>
                    <button
                        onClick={() => setSort('time')}
                        className={`px-3 py-1.5 text-sm rounded-md transition ${sort === 'time' ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-700'
                            }`}
                    >
                        Latest
                    </button>
                </div>
            </div>

            {/* Learning Progress & Values */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
                <LearningProgress />
                <ValuesStatusWidget />
            </div>

            {/* Content */}
            {loading && <LoadingState message="Loading feed..." />}
            {error && <ErrorMessage message={error} onRetry={refetch} />}
            {!loading && !error && posts.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                    <Inbox className="w-12 h-12 text-gray-300 mb-3" />
                    <p className="text-gray-500 font-medium">No posts yet</p>
                    <p className="text-gray-400 text-sm mt-1">Posts will appear here after pipeline cycles run</p>
                </div>
            )}
            {!loading && !error && posts.length > 0 && (
                <>
                    <div className="space-y-3">
                        {posts.map((post) => (
                            <PostCard key={post.id} post={post} onFeedbackSubmitted={refetch} />
                        ))}
                    </div>
                    <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
                </>
            )}
        </div>
    );
}
