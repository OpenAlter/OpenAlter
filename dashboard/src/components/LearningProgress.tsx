// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import { Brain, TrendingUp, Target } from 'lucide-react';

interface InterestProfile {
    version: number;
    total_positive: number;
    total_negative: number;
    top_topics: string[];
    confidence: number;
    last_updated: string | null;
    has_minimum_data: boolean;
}

interface FeedbackStats {
    total: number;
    positive: number;
    negative: number;
    profile_confidence: number;
}

const MINIMUM_FEEDBACK = 20;

export default function LearningProgress() {
    const [profile, setProfile] = useState<InterestProfile | null>(null);
    const [stats, setStats] = useState<FeedbackStats | null>(null);
    const [loading, setLoading] = useState(true);

    const fetchData = useCallback(async () => {
        try {
            const api = getApiClient();
            const [profileRes, statsRes] = await Promise.all([
                api.request<{ data: InterestProfile }>('/api/v1/feedback/interest-profile'),
                api.request<{ data: FeedbackStats }>('/api/v1/feedback/stats'),
            ]);
            setProfile(profileRes.data);
            setStats(statsRes.data);
        } catch {
            /* silent fail — widget is non-critical */
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { fetchData(); }, [fetchData]);

    if (loading || !stats) {
        return (
            <div className="bg-white rounded-lg border border-gray-200 p-4 animate-pulse">
                <div className="h-4 bg-gray-200 rounded w-1/2 mb-3" />
                <div className="h-2 bg-gray-200 rounded w-full mb-2" />
                <div className="h-3 bg-gray-200 rounded w-3/4" />
            </div>
        );
    }

    const progress = Math.min(1, stats.total / MINIMUM_FEEDBACK);
    const remaining = Math.max(0, MINIMUM_FEEDBACK - stats.total);

    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4">
            {/* Header */}
            <div className="flex items-center gap-2 mb-3">
                <Brain className="w-4 h-4 text-purple-600" />
                <h3 className="text-sm font-semibold text-gray-900">Učení preferencí</h3>
            </div>

            {/* Progress bar */}
            <div className="mb-3">
                <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                    <span>{stats.total} / {MINIMUM_FEEDBACK} hodnocení</span>
                    <span>{Math.round(progress * 100)}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                        className={`h-2 rounded-full transition-all duration-500 ${
                            progress >= 1 ? 'bg-green-500' : 'bg-purple-500'
                        }`}
                        style={{ width: `${progress * 100}%` }}
                    />
                </div>
                {remaining > 0 && (
                    <p className="text-xs text-gray-400 mt-1">
                        Ohodnoťte ještě {remaining} postů pro lepší doporučení
                    </p>
                )}
            </div>

            {/* Confidence */}
            {profile && profile.confidence > 0 && (
                <div className="flex items-center gap-2 mb-2">
                    <TrendingUp className="w-3.5 h-3.5 text-blue-500" />
                    <span className="text-xs text-gray-600">
                        Spolehlivost: <strong>{Math.round(profile.confidence * 100)}%</strong>
                    </span>
                </div>
            )}

            {/* Top topics */}
            {profile && profile.top_topics.length > 0 && (
                <div className="flex items-start gap-2">
                    <Target className="w-3.5 h-3.5 text-green-500 mt-0.5" />
                    <div className="flex flex-wrap gap-1">
                        {profile.top_topics.slice(0, 5).map((topic) => (
                            <span
                                key={topic}
                                className="text-xs bg-green-50 text-green-700 px-1.5 py-0.5 rounded"
                            >
                                {topic}
                            </span>
                        ))}
                    </div>
                </div>
            )}

            {/* Feedback breakdown */}
            <div className="flex items-center gap-3 mt-3 pt-3 border-t border-gray-100">
                <span className="text-xs text-green-600">👍 {stats.positive}</span>
                <span className="text-xs text-red-500">👎 {stats.negative}</span>
            </div>
        </div>
    );
}
