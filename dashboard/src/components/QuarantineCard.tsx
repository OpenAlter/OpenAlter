// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { LifeBuoy, Tag, BarChart3 } from 'lucide-react';
import { useState } from 'react';
import type { QuarantinePost } from '../types/api';
import { timeAgo } from '../utils/time';
import { getApiClient } from '../api/client';

const levelColors: Record<string, string> = {
    L1: 'bg-gray-100 text-gray-700',
    L2: 'bg-orange-100 text-orange-700',
    L3: 'bg-red-100 text-red-700',
};

const reasonLabels: Record<string, string> = {
    blocklist_account: 'Muted account',
    blocklist_keyword: 'Muted keyword',
    keyword_block: 'Muted keyword',
    language: 'Language filter',
    dedup: 'Duplicate',
    spam: 'Spam',
    below_threshold: 'Low relevance',
};

interface QuarantineCardProps {
    post: QuarantinePost;
    onRescued?: () => void;
}

export default function QuarantineCard({ post, onRescued }: QuarantineCardProps) {
    const [rescuing, setRescuing] = useState(false);
    const [rescued, setRescued] = useState(post.rescued);
    const isDedup = post.rejectionReason === 'dedup';

    const handleRescue = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (rescuing || rescued || isDedup) return;
        setRescuing(true);
        try {
            await getApiClient().rescuePost(post.id);
            setRescued(true);
            onRescued?.();
        } catch {
            /* silent */
        } finally {
            setRescuing(false);
        }
    };

    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4 hover:border-gray-300 hover:shadow-sm transition">
            {/* Header */}
            <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                    <span className="font-medium text-gray-900 text-sm">
                        {post.author.handle}
                    </span>
                    <span className="text-xs text-gray-400">
                        {post.author.displayName}
                    </span>
                    <span className="text-xs text-gray-400">
                        {timeAgo(post.postCreatedAt)}
                    </span>
                </div>
                {rescued ? (
                    <span className="text-xs font-medium text-green-700 bg-green-100 px-2 py-0.5 rounded-full">
                        Rescued ✓
                    </span>
                ) : isDedup ? (
                    <span className="text-xs font-medium text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">
                        Duplicate
                    </span>
                ) : (
                    <button
                        onClick={handleRescue}
                        disabled={rescuing}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 disabled:opacity-50 transition"
                    >
                        <LifeBuoy className="w-3.5 h-3.5" />
                        {rescuing ? 'Rescuing...' : 'Rescue'}
                    </button>
                )}
            </div>

            {/* Content */}
            <p className="text-gray-700 text-sm leading-relaxed mb-3 line-clamp-2">
                {post.content}
            </p>

            {/* Badges */}
            <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-xs font-medium px-2 py-0.5 rounded-full uppercase ${levelColors[post.filterLevel] ?? 'bg-gray-100 text-gray-700'}`}>
                    {post.filterLevel}
                </span>
                <span className="inline-flex items-center gap-1 text-xs text-gray-500">
                    <Tag className="w-3 h-3" />
                    {reasonLabels[post.rejectionReason] ?? post.rejectionReason}
                </span>
                {post.rejectionDetail && (
                    <span className="text-xs text-gray-400 italic">{post.rejectionDetail}</span>
                )}
                {post.l3Relevance != null && (
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500">
                        <BarChart3 className="w-3 h-3" />
                        {(post.l3Relevance * 100).toFixed(0)}%
                    </span>
                )}
            </div>
        </div>
    );
}
