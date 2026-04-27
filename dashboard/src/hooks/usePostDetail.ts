// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect } from 'react';
import { getApiClient } from '../api/client';
import type { PostDetail } from '../types/api';

export function usePostDetail(id: string) {
    const [post, setPost] = useState<PostDetail | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        async function fetch() {
            setLoading(true);
            setError(null);
            try {
                const res = await getApiClient().getPost(id);
                setPost(res.data);
            } catch (err) {
                setError(err instanceof Error ? err.message : 'Failed to load post');
            } finally {
                setLoading(false);
            }
        }
        fetch();
    }, [id]);

    const refetch = async () => {
        try {
            const res = await getApiClient().getPost(id);
            setPost(res.data);
        } catch {
            /* silent refetch failure */
        }
    };

    return { post, loading, error, refetch };
}
