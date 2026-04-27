// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { usePostDetail } from '../hooks/usePostDetail';
import { useFeedback } from '../hooks/useFeedback';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import { timeAgo } from '../utils/time';

function getRelevanceColor(score: number | null): string {
    if (score === null) return 'text-gray-400';
    if (score >= 0.8) return 'text-green-600 bg-green-50';
    if (score >= 0.5) return 'text-yellow-600 bg-yellow-50';
    return 'text-red-600 bg-red-50';
}

export default function PostDetailPage() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { post, loading, error, refetch } = usePostDetail(id!);
    const { submitFeedback, submitting } = useFeedback(id!, refetch);
    const [note, setNote] = useState('');

    if (loading) return <LoadingState message="Loading post..." />;
    if (error) return <ErrorMessage message={error} onRetry={() => navigate('/feed')} />;
    if (!post) return <ErrorMessage message="Post not found" />;

    return (
        <div className="max-w-3xl">
            {/* Back */}
            <button
                onClick={() => navigate('/feed')}
                className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900 mb-6 transition"
            >
                <ArrowLeft className="w-4 h-4" />
                Back to Feed
            </button>

            {/* Post */}
            <div className="bg-white rounded-lg border border-gray-200 p-6">
                {/* Header */}
                <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                        <span className="font-semibold text-gray-900">{post.author.displayName || post.author.handle}</span>
                        <span className="text-sm text-gray-400">{timeAgo(post.createdAt)}</span>
                        {post.platform && (
                            <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded">{post.platform}</span>
                        )}
                    </div>
                    {post.rawUrl && (
                        <a
                            href={post.rawUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800"
                        >
                            Source <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                    )}
                </div>

                {/* Content */}
                <div className="text-gray-800 leading-relaxed mb-6 whitespace-pre-wrap">
                    {post.content}
                </div>

                {/* L2 Section */}
                <div className="border-t border-gray-100 pt-4 mb-4">
                    <h3 className="text-sm font-semibold text-gray-600 mb-2">L2 Categorization</h3>
                    <div className="flex items-center gap-3 text-sm">
                        {post.l2Category && (
                            <span className="bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full text-xs font-medium">
                                {post.l2Category}
                            </span>
                        )}
                        {post.l2Sentiment && <span className="text-gray-500">Sentiment: {post.l2Sentiment}</span>}
                        {post.l2Confidence !== null && (
                            <span className="text-gray-500">Confidence: {Math.round(post.l2Confidence * 100)}%</span>
                        )}
                    </div>
                </div>

                {/* L3 Section */}
                <div className="border-t border-gray-100 pt-4 mb-4">
                    <h3 className="text-sm font-semibold text-gray-600 mb-2">L3 Relevance Scoring</h3>
                    <div className="flex items-center gap-3 text-sm">
                        {post.l3Relevance !== null && (
                            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${getRelevanceColor(post.l3Relevance)}`}>
                                {Math.round(post.l3Relevance * 100)}% relevant
                            </span>
                        )}
                        {post.l3Summary && <span className="text-gray-500">{post.l3Summary}</span>}
                    </div>
                    {post.l3Reason && <p className="text-sm text-gray-500 mt-1">{post.l3Reason}</p>}
                </div>

                {/* Shell 9: Cross-validation Section */}
                {post.crossValidation && (
                    <div className="border-t border-gray-100 pt-4 mb-4">
                        <h3 className="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1.5">
                            ⚖️ Cross-validation
                        </h3>
                        <div className="space-y-1.5 text-sm">
                            <div className="flex items-center gap-2">
                                <span className="text-gray-500">Primary:</span>
                                <span className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">{post.crossValidation.primaryModel}</span>
                                <span className="font-semibold">{Math.round(post.crossValidation.primaryScore * 100)}%</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="text-gray-500">Validator:</span>
                                <span className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">{post.crossValidation.validatorModel}</span>
                                <span className="font-semibold">{Math.round(post.crossValidation.validatorScore * 100)}%</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className="text-gray-500">Status:</span>
                                <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${post.crossValidation.agreement
                                    ? 'bg-green-100 text-green-700'
                                    : 'bg-amber-100 text-amber-700'
                                }`}>
                                    {post.crossValidation.agreement ? 'Agreement' : 'Disagreement'}
                                </span>
                                <span className="text-xs text-gray-400">
                                    (Δ {Math.round(post.crossValidation.delta * 100)}%)
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Shell 9: Dissenting View / Kritická kontrola */}
                {post.dissentingView && post.dissentingView.applicableCount > 0 && (
                    <div className="border-t border-gray-100 pt-4 mb-4">
                        <h3 className="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1.5">
                            💬 Kritická kontrola
                            <span className="text-xs font-normal text-gray-400">
                                ({post.dissentingView.applicableCount} of 7 checks applicable)
                            </span>
                        </h3>
                        <div className="space-y-2">
                            {post.dissentingView.checks
                                ?.filter((c: { applicable: boolean }) => c.applicable)
                                .map((check: { id: string; name: string; finding: string | null }) => (
                                    <div key={check.id} className="flex items-start gap-2 text-sm">
                                        <span className="text-amber-500 mt-0.5">⚠️</span>
                                        <div>
                                            <span className="font-medium text-gray-700">{check.name}:</span>{' '}
                                            <span className="text-gray-500">{check.finding}</span>
                                        </div>
                                    </div>
                                ))}
                        </div>
                        {post.dissentingView.hasAlternative && post.dissentingView.alternativeInterpretation && (
                            <div className="mt-3 p-3 bg-blue-50 rounded-lg">
                                <p className="text-sm text-blue-800">
                                    <span className="font-medium">Alternative interpretation: </span>
                                    {post.dissentingView.alternativeInterpretation}
                                </p>
                                {post.dissentingView.confidence !== null && (
                                    <p className="text-xs text-blue-500 mt-1">
                                        Confidence: {Math.round(post.dissentingView.confidence * 100)}%
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* Feedback */}
                <div className="border-t border-gray-100 pt-4">
                    <h3 className="text-sm font-semibold text-gray-600 mb-3">Feedback</h3>
                    {post.feedback ? (
                        <div className="text-sm">
                            <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium ${post.feedback.action === 'approve' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                                }`}>
                                {post.feedback.action === 'approve' ? '✓ Approved' : '✗ Rejected'}
                            </span>
                            {post.feedback.note && (
                                <p className="text-gray-500 mt-2 text-sm">Note: {post.feedback.note}</p>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <textarea
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="Optional note..."
                                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm resize-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                rows={2}
                            />
                            <div className="flex gap-2">
                                <button
                                    onClick={() => submitFeedback('approve', note || undefined)}
                                    disabled={submitting}
                                    className="px-4 py-2 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700 disabled:opacity-50 transition"
                                >
                                    Approve
                                </button>
                                <button
                                    onClick={() => submitFeedback('reject', note || undefined)}
                                    disabled={submitting}
                                    className="px-4 py-2 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700 disabled:opacity-50 transition"
                                >
                                    Reject
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
