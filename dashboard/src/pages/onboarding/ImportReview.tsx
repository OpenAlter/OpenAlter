// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path B Step 3 — review the imported profile inline before continuing
 * to Filters/Sources/Review.
 *
 * Four editable sections (topics, anti-prefs, sources, tone) plus an
 * info banner showing the import source and any FORBIDDEN_PATTERNS scrub
 * / 200-char truncation counts surfaced by the validate-import endpoint.
 */

import { useState } from 'react';
import type {
    ArchetypeSource,
    ArchetypeTopic,
    ImportSourceLabel,
} from '../../api/client';

const SOURCE_LABEL_DISPLAY: Record<ImportSourceLabel, string> = {
    chatgpt: 'ChatGPT',
    claude: 'Claude',
    other: 'another AI tool',
};

export interface ImportReviewProps {
    sourceLabel: ImportSourceLabel;
    scrubbedCount: number;
    truncatedCount: number;
    topics: ArchetypeTopic[];
    onTopicsChange: (topics: ArchetypeTopic[]) => void;
    antiPreferences: string[];
    onAntiPreferencesChange: (antiPreferences: string[]) => void;
    preferredSources: ArchetypeSource[];
    onPreferredSourcesChange: (sources: ArchetypeSource[]) => void;
    tone: 'serious' | 'casual' | 'technical' | 'mixed';
    onToneChange: (tone: 'serious' | 'casual' | 'technical' | 'mixed') => void;
    onReimport: () => void;
    onFallbackToPathC: () => void;
}

export function ImportReview(props: ImportReviewProps) {
    const {
        sourceLabel,
        scrubbedCount,
        truncatedCount,
        topics,
        onTopicsChange,
        antiPreferences,
        onAntiPreferencesChange,
        preferredSources,
        onPreferredSourcesChange,
        tone,
        onToneChange,
        onReimport,
        onFallbackToPathC,
    } = props;

    return (
        <div>
            <div className="bg-blue-50 border border-blue-200 rounded p-3 mb-4 text-sm text-blue-900 flex justify-between items-start gap-3">
                <div>
                    Imported from {SOURCE_LABEL_DISPLAY[sourceLabel]}. You can
                    re-import or switch to manual setup if anything looks
                    wrong.
                </div>
                <div className="flex gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={onReimport}
                        className="text-xs underline hover:text-blue-700"
                    >
                        Re-import
                    </button>
                    <button
                        type="button"
                        onClick={onFallbackToPathC}
                        className="text-xs underline hover:text-blue-700"
                    >
                        Pick categories
                    </button>
                </div>
            </div>

            <h1 className="text-2xl font-semibold text-gray-900">
                Here's what we imported
            </h1>
            <p className="mt-2 text-sm text-gray-600">
                Review and edit anything that doesn't fit. You can drop topics,
                adjust weights, and remove sources before applying.
            </p>

            {scrubbedCount > 0 && (
                <div className="mt-3 p-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900">
                    We cleaned {scrubbedCount}{' '}
                    {scrubbedCount === 1 ? 'entry' : 'entries'} that contained
                    content we don't pass through to your filter (auto-removed
                    for safety).
                </div>
            )}
            {truncatedCount > 0 && (
                <div className="mt-2 p-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900">
                    We trimmed {truncatedCount}{' '}
                    {truncatedCount === 1 ? 'entry' : 'entries'} that were over
                    our length limit.
                </div>
            )}

            <Section
                title={`Topics OpenAlter will look for (${topics.length})`}
                helper="Imported topics. Drag the slider to adjust how strongly each one weighs in your feed. Higher = OpenAlter prioritizes posts about it. Drop any that don't fit by clicking ×."
            >
                {topics.length === 0 ? (
                    <Empty>No topics imported.</Empty>
                ) : (
                    <ul className="space-y-2">
                        {topics.map((t) => (
                            <li
                                key={t.id}
                                className="p-3 border border-gray-200 rounded"
                            >
                                <div className="flex items-start gap-3">
                                    <div className="flex-1 min-w-0">
                                        <div className="text-sm text-gray-900">
                                            {t.description}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onTopicsChange(
                                                topics.filter(
                                                    (x) => x.id !== t.id,
                                                ),
                                            )
                                        }
                                        aria-label="remove topic"
                                        className="text-gray-400 hover:text-red-600 text-lg leading-none px-1"
                                    >
                                        ×
                                    </button>
                                </div>
                                <div className="mt-2 flex items-center gap-2">
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.05}
                                        value={t.weight}
                                        onChange={(e) =>
                                            onTopicsChange(
                                                topics.map((x) =>
                                                    x.id === t.id
                                                        ? {
                                                              ...x,
                                                              weight:
                                                                  parseFloat(
                                                                      e.target
                                                                          .value,
                                                                  ),
                                                          }
                                                        : x,
                                                ),
                                            )
                                        }
                                        className="flex-1"
                                    />
                                    <span className="text-xs text-gray-700 w-10 text-right">
                                        {t.weight.toFixed(2)}
                                    </span>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section
                title={`Things OpenAlter will downrank (${antiPreferences.length})`}
                helper="These tell OpenAlter what kind of content to filter out, in your own words."
            >
                <ChipEditor
                    values={antiPreferences}
                    onChange={onAntiPreferencesChange}
                />
            </Section>

            <Section
                title={`Sources to follow (${preferredSources.length})`}
                helper="Suggested sources from your import. We'll add them to your priority list. You can review and adjust later in Sources."
            >
                {preferredSources.length === 0 ? (
                    <Empty>No sources imported.</Empty>
                ) : (
                    <ul className="space-y-1.5">
                        {preferredSources.map((s) => (
                            <li
                                key={`${s.platform}:${s.source_id}`}
                                className="flex items-center justify-between p-2 border border-gray-200 rounded text-sm"
                            >
                                <div className="min-w-0">
                                    <div className="font-medium text-gray-900 truncate">
                                        {s.name}
                                    </div>
                                    <div className="text-xs text-gray-500 font-mono">
                                        {s.platform} · {s.priority}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() =>
                                        onPreferredSourcesChange(
                                            preferredSources.filter(
                                                (x) =>
                                                    !(
                                                        x.platform ===
                                                            s.platform &&
                                                        x.source_id ===
                                                            s.source_id
                                                    ),
                                            ),
                                        )
                                    }
                                    className="text-gray-400 hover:text-red-600 text-lg leading-none px-1"
                                    aria-label="remove source"
                                >
                                    ×
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section
                title="Tone"
                helper="This shapes how OpenAlter weighs different writing styles."
            >
                <div className="flex gap-2 flex-wrap">
                    {(['serious', 'casual', 'technical', 'mixed'] as const).map(
                        (t) => (
                            <button
                                key={t}
                                type="button"
                                onClick={() => onToneChange(t)}
                                className={`px-3 py-1.5 text-sm rounded border ${
                                    tone === t
                                        ? 'border-blue-500 bg-blue-50 text-blue-700'
                                        : 'border-gray-300 text-gray-700'
                                }`}
                            >
                                {t}
                            </button>
                        ),
                    )}
                </div>
            </Section>
        </div>
    );
}

function Section({
    title,
    helper,
    children,
}: {
    title: string;
    helper: string;
    children: React.ReactNode;
}) {
    return (
        <div className="mt-6">
            <h2 className="text-sm font-medium text-gray-900">{title}</h2>
            <p className="text-xs text-gray-500 mt-0.5 mb-3">{helper}</p>
            {children}
        </div>
    );
}

function Empty({ children }: { children: React.ReactNode }) {
    return (
        <div className="text-xs text-gray-500 bg-gray-50 p-3 rounded">
            {children}
        </div>
    );
}

function ChipEditor({
    values,
    onChange,
}: {
    values: string[];
    onChange: (v: string[]) => void;
}) {
    const [draft, setDraft] = useState('');
    function add() {
        const v = draft.trim();
        if (!v || values.includes(v)) return;
        onChange([...values, v]);
        setDraft('');
    }
    return (
        <div>
            <div className="flex gap-2">
                <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            add();
                        }
                    }}
                    className="flex-1 border border-gray-300 rounded px-3 py-1.5 text-sm"
                    placeholder="Type and press Enter"
                />
                <button
                    type="button"
                    onClick={add}
                    disabled={!draft.trim()}
                    className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-sm rounded"
                >
                    Add
                </button>
            </div>
            {values.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                    {values.map((v, i) => (
                        <li
                            key={`${v}-${i}`}
                            className="flex items-center gap-1 px-2 py-1 bg-gray-100 rounded text-xs"
                        >
                            <span>{v}</span>
                            <button
                                type="button"
                                onClick={() =>
                                    onChange(values.filter((_, j) => j !== i))
                                }
                                className="text-gray-500 hover:text-red-700"
                                aria-label="remove"
                            >
                                ×
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
