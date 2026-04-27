// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useNavigate } from 'react-router-dom';
import type { FeedPost, PostMedia } from '../types/api';
import { timeAgo } from '../utils/time';
import FeedbackButtons from './FeedbackButtons';

function parseFirstMedia(raw: string | null): PostMedia | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) return null;
        return parsed[0] as PostMedia;
    } catch { return null; }
}

const categoryColors: Record<string, string> = {
    technology: 'bg-blue-100 text-blue-800',
    science: 'bg-green-100 text-green-800',
    politics: 'bg-red-100 text-red-800',
    finance: 'bg-yellow-100 text-yellow-800',
    education: 'bg-purple-100 text-purple-800',
    health: 'bg-pink-100 text-pink-800',
    entertainment: 'bg-indigo-100 text-indigo-800',
    sports: 'bg-orange-100 text-orange-800',
};

function getCategoryColor(category: string | null): string {
    if (!category) return 'bg-gray-100 text-gray-600';
    return categoryColors[category.toLowerCase()] ?? 'bg-gray-100 text-gray-800';
}

function getRelevanceColor(score: number | null): string {
    if (score === null) return 'text-gray-400';
    if (score >= 0.8) return 'text-green-600';
    if (score >= 0.5) return 'text-yellow-600';
    return 'text-red-500';
}

interface PostCardProps {
    post: FeedPost;
    onFeedbackSubmitted?: () => void;
}

/**
 * 16:9 thumbnail for the first media entry. Prefers the pre-signed local URL
 * (cached under `Cache-Control: immutable`) and falls back to the remote CDN
 * when the downloader hasn't written the file yet. Video uses `preload="none"`
 * so the MP4 only loads after user interaction — playback is click-to-play
 * inside the detail view, not the list card.
 */
function PostMediaThumb({ media }: { media: PostMedia }) {
    const isVideo = media.type === 'video';
    const isPlayable = isVideo || media.type === 'gif';
    const primary = media.local_url ?? media.url;
    const poster = media.local_poster_url ?? media.poster_url;

    return (
        <div
            className="relative w-full mb-3 overflow-hidden rounded-md bg-gray-100"
            style={{ aspectRatio: '16 / 9' }}
            onClick={(e) => { if (isPlayable) e.stopPropagation(); }}
        >
            {isVideo ? (
                <video
                    controls
                    preload="none"
                    poster={poster}
                    src={primary}
                    className="absolute inset-0 w-full h-full object-cover"
                />
            ) : (
                <img
                    loading="lazy"
                    src={primary}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover"
                />
            )}
        </div>
    );
}

export default function PostCard({ post, onFeedbackSubmitted }: PostCardProps) {
    const navigate = useNavigate();
    const media = parseFirstMedia(post.mediaJson);

    return (
        <div
            onClick={() => navigate(`/feed/${encodeURIComponent(post.id)}`)}
            className="bg-white rounded-lg border border-gray-200 p-4 hover:border-gray-300 hover:shadow-sm cursor-pointer transition"
        >
            {/* Header */}
            <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                    <span className="font-medium text-gray-900 text-sm">{post.author.displayName || post.author.handle}</span>
                    <span className="text-xs text-gray-400">{timeAgo(post.createdAt)}</span>
                    {post.platform && (
                        <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded">
                            {post.platform}
                        </span>
                    )}
                </div>
                <FeedbackButtons
                    postId={post.id}
                    currentAction={post.feedback?.action ?? null}
                    onFeedbackSubmitted={onFeedbackSubmitted}
                />
            </div>

            {/* Content */}
            <p className="text-gray-700 text-sm leading-relaxed mb-3 line-clamp-3">
                {post.content}
            </p>

            {media && <PostMediaThumb media={media} />}

            {/* Badges */}
            <div className="flex items-center gap-2 flex-wrap">
                {post.l2Category && (
                    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${getCategoryColor(post.l2Category)}`}>
                        {post.l2Category}
                    </span>
                )}
                {post.l3Relevance !== null && (
                    <span className={`text-xs font-semibold ${getRelevanceColor(post.l3Relevance)}`}>
                        {Math.round(post.l3Relevance * 100)}% relevant
                    </span>
                )}
                {post.l2Confidence !== null && (
                    <span className="text-xs text-gray-400">
                        conf: {Math.round(post.l2Confidence * 100)}%
                    </span>
                )}
                {post.disagreementFlag && (
                    <span className="text-xs text-amber-500" title="Cross-validation disagreement">⚖️</span>
                )}
                {post.hasDissentingView && (
                    <span className="text-xs text-blue-500" title="Dissenting view available">💬</span>
                )}
            </div>
        </div>
    );
}
