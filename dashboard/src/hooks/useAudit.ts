// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useCallback } from 'react';
import { getApiClient } from '../api/client';
import type { AuditEntry } from '../types/api';

const LIMIT = 25;

export function useAudit() {
    const [entries, setEntries] = useState<AuditEntry[]>([]);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [actionFilter, setActionFilter] = useState<string | undefined>(undefined);
    const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fetchAudit = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const offset = (page - 1) * LIMIT;
            const res = await getApiClient().getAuditLog({ offset, limit: LIMIT, action: actionFilter });
            setEntries(res.entries);
            setTotalPages(Math.max(1, Math.ceil(res.total / LIMIT)));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load audit log');
        } finally {
            setLoading(false);
        }
    }, [page, actionFilter]);

    useEffect(() => { fetchAudit(); }, [fetchAudit]);

    const changeFilter = (action: string | undefined) => {
        setActionFilter(action);
        setPage(1);
    };

    const toggleExpand = (id: number) => {
        setExpandedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    return { entries, page, setPage, totalPages, actionFilter, changeFilter, expandedIds, toggleExpand, loading, error, refetch: fetchAudit };
}
