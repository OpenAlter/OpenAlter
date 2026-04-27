// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { getApiClient } from '../api/client';

export function useFeedback(postId: string, onSuccess?: () => void) {
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submitFeedback = async (action: 'approve' | 'reject', note?: string) => {
        setSubmitting(true);
        setError(null);
        try {
            await getApiClient().submitFeedback(postId, action, note);
            onSuccess?.();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit feedback');
        } finally {
            setSubmitting(false);
        }
    };

    return { submitFeedback, submitting, error };
}
