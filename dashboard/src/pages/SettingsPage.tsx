// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useMemo } from 'react';
import { Settings as SettingsIcon } from 'lucide-react';
import { useConfig } from '../hooks/useConfig';
import { useRestartPending } from '../components/RestartPendingContext';
import SectionForm from '../components/SectionForm';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import type { AllowlistEntry } from '../api/client';

const SECTION_ORDER: Array<{ id: AllowlistEntry['section']; title: string; blurb: string }> = [
    { id: 'scheduler',   title: 'Scheduler',   blurb: 'How often the pipeline runs.' },
    { id: 'engagement',  title: 'Engagement',  blurb: 'Limits and style for outbound actions.' },
    { id: 'performance', title: 'Performance', blurb: 'LLM concurrency and validation.' },
    { id: 'ollama',      title: 'Ollama',      blurb: 'Local model endpoint and timeouts.' },
    { id: 'identity',    title: 'Identity',    blurb: 'Operator identity.' },
    { id: 'scraper',     title: 'Media downloads', blurb: 'Per-post image, GIF, and video downloads. Applies on next restart.' },
];

export default function SettingsPage() {
    const { state, loading, error, saveSection, refetch } = useConfig();
    const { addMany } = useRestartPending();

    const bySection = useMemo(() => {
        const out: Record<string, AllowlistEntry[]> = {};
        if (!state) return out;
        for (const e of state.entries) {
            if (e.section === 'mobile') continue;
            (out[e.section] ??= []).push(e);
        }
        return out;
    }, [state]);

    if (loading) return <LoadingState message="Loading settings…" />;
    if (error || !state) return <ErrorMessage message={error ?? 'Failed to load'} onRetry={refetch} />;

    return (
        <div className="max-w-5xl mx-auto py-6 px-4 space-y-6">
            <div className="flex items-start gap-3">
                <SettingsIcon className="w-6 h-6 text-gray-700" />
                <div>
                    <h1 className="text-2xl font-semibold text-gray-900">Settings</h1>
                    <p className="text-sm text-gray-500 mt-1">
                        Operational config. Auth and network binding stay CLI-only.
                    </p>
                </div>
            </div>

            {SECTION_ORDER.map((s) => {
                const entries = bySection[s.id] ?? [];
                if (entries.length === 0) return null;
                const values: Record<string, unknown> = {};
                for (const e of entries) values[e.path] = state.values[e.path];
                return (
                    <div key={s.id} className="space-y-2">
                        <p className="text-sm text-gray-500 px-1">{s.blurb}</p>
                        <SectionForm
                            title={s.title}
                            entries={entries}
                            values={values}
                            onSave={async (dirty) => {
                                const res = await saveSection(dirty);
                                addMany(res.restartRequiredPaths);
                                return res;
                            }}
                        />
                    </div>
                );
            })}
        </div>
    );
}
