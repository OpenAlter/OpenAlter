// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { QuarantinePost, QuarantineStats } from '../types/api';

export function useQuarantine() {
    const [posts, setPosts] = useState<QuarantinePost[]>([]);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);
    const [tab, setTab] = useState<'review' | 'technical'>('review');
    const [stats, setStats] = useState<QuarantineStats | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fetchQuarantine = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await getApiClient().getQuarantine({ page, per_page: 20, tab });
            setPosts(res.data);
            setTotalPages(res.pagination.total_pages);
            setTotal(res.pagination.total);
            setStats(res.stats);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load quarantine');
        } finally {
            setLoading(false);
        }
    }, [page, tab]);

    useEffect(() => { fetchQuarantine(); }, [fetchQuarantine]);

    const changeTab = (newTab: 'review' | 'technical') => {
        setTab(newTab);
        setPage(1);
    };

    return { posts, page, setPage, totalPages, total, tab, changeTab, stats, loading, error, refetch: fetchQuarantine };
}

export function useQuarantineBadge() {
    const [count, setCount] = useState(0);

    const fetchBadge = useCallback(async () => {
        try {
            const res = await getApiClient().getQuarantineBadge();
            setCount(res.data.count);
        } catch {
            // Badge fetch failure is not critical
        }
    }, []);

    useEffect(() => {
        fetchBadge();
        const interval = setInterval(fetchBadge, 60_000); // refresh every minute
        return () => clearInterval(interval);
    }, [fetchBadge]);

    return { count };
}
