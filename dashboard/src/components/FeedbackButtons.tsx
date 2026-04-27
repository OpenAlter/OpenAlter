// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { ThumbsUp, ThumbsDown } from 'lucide-react';
import { useFeedback } from '../hooks/useFeedback';

interface FeedbackButtonsProps {
    postId: string;
    currentAction: string | null;
    onFeedbackSubmitted?: () => void;
}

export default function FeedbackButtons({ postId, currentAction, onFeedbackSubmitted }: FeedbackButtonsProps) {
    const { submitFeedback, submitting } = useFeedback(postId, onFeedbackSubmitted);
    const [optimistic, setOptimistic] = useState<string | null>(currentAction);

    const handleClick = async (action: 'approve' | 'reject', e: React.MouseEvent) => {
        e.stopPropagation();
        if (submitting) return;
        setOptimistic(action);
        try {
            await submitFeedback(action);
        } catch {
            setOptimistic(currentAction); // revert
        }
    };

    return (
        <div className="flex items-center gap-1">
            <button
                onClick={(e) => handleClick('approve', e)}
                disabled={submitting}
                className={`p-1.5 rounded-md transition ${optimistic === 'approve'
                        ? 'bg-green-100 text-green-700'
                        : 'text-gray-400 hover:text-green-600 hover:bg-green-50'
                    }`}
                title="Approve"
            >
                <ThumbsUp className="w-4 h-4" />
            </button>
            <button
                onClick={(e) => handleClick('reject', e)}
                disabled={submitting}
                className={`p-1.5 rounded-md transition ${optimistic === 'reject'
                        ? 'bg-red-100 text-red-700'
                        : 'text-gray-400 hover:text-red-600 hover:bg-red-50'
                    }`}
                title="Reject"
            >
                <ThumbsDown className="w-4 h-4" />
            </button>
        </div>
    );
}
