// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { FeedPost } from '../types/api';

export function useFeed() {
    const [posts, setPosts] = useState<FeedPost[]>([]);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [sort, setSort] = useState<'relevance' | 'time'>('relevance');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fetchFeed = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await getApiClient().getFeed({ page, sort });
            setPosts(res.data);
            setTotalPages(res.pagination.totalPages);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load feed');
        } finally {
            setLoading(false);
        }
    }, [page, sort]);

    useEffect(() => {
        fetchFeed();
    }, [fetchFeed]);

    return { posts, page, setPage, totalPages, sort, setSort, loading, error, refetch: fetchFeed };
}
