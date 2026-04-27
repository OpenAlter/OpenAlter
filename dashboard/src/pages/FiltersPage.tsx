// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from 'react';
import { Filter as FilterIcon, Plus, Trash2, Play, Loader2, Save, X } from 'lucide-react';
import { useConfig } from '../hooks/useConfig';
import { useInterests } from '../hooks/useInterests';
import SectionForm from '../components/SectionForm';
import ChipInput from '../components/ChipInput';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import { getApiClient } from '../api/client';
import type { AllowlistEntry, DryRunResult, Interest } from '../api/client';

const NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,63}$/i;

export default function FiltersPage() {
    const config = useConfig();
    const interestsState = useInterests();

    const filterEntries = useMemo<AllowlistEntry[]>(() => {
        if (!config.state) return [];
        return config.state.entries.filter((e) => e.section === 'filters');
    }, [config.state]);

    if (config.loading || interestsState.loading) return <LoadingState message="Loading filters…" />;
    if (config.error || !config.state) {
        return <ErrorMessage message={config.error ?? 'Failed to load'} onRetry={config.refetch} />;
    }
    if (interestsState.error || !interestsState.state) {
        return <ErrorMessage message={interestsState.error ?? 'Failed to load'} onRetry={interestsState.refetch} />;
    }

    const thresholdEntry = filterEntries.find((e) => e.path === 'filters.layer3.relevance_threshold');
    const muteEntries = filterEntries.filter(
        (e) =>
            e.path === 'filters.layer1.muted_accounts' ||
            e.path === 'filters.layer1.muted_keywords' ||
            e.path === 'filters.layer1.allowed_languages' ||
            e.path === 'filters.layer1.language_detection',
    );

    const values = config.state.values;

    return (
        <div className="max-w-5xl mx-auto py-6 px-4 space-y-6">
            <div className="flex items-start gap-3">
                <FilterIcon className="w-6 h-6 text-gray-700" />
                <div>
                    <h1 className="text-2xl font-semibold text-gray-900">Filters</h1>
                    <p className="text-sm text-gray-500 mt-1">
                        Shape what passes through to your feed. Changes take effect on the next scheduler cycle.
                    </p>
                </div>
            </div>

            <InterestsPanel
                interests={interestsState.state.interests}
                onPut={interestsState.put}
                onDelete={interestsState.remove}
            />

            {thresholdEntry && (
                <ThresholdPanel
                    entry={thresholdEntry}
                    value={Number(values[thresholdEntry.path] ?? 0.3)}
                    onSaved={() => void config.refetch()}
                />
            )}

            {muteEntries.length > 0 && (
                <SectionForm
                    title="Mutes (L1)"
                    entries={muteEntries}
                    values={Object.fromEntries(muteEntries.map((e) => [e.path, values[e.path]]))}
                    onSave={async (dirty) => config.saveSection(dirty)}
                />
            )}

            <DryRunPanel />
        </div>
    );
}

// ─── Interests ───────────────────────────────────────────────

function InterestsPanel({
    interests,
    onPut,
    onDelete,
}: {
    interests: Record<string, Interest>;
    onPut: (name: string, body: Interest) => Promise<{ ok: true } | { ok: false; error: string }>;
    onDelete: (name: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
    const [editing, setEditing] = useState<{ name: string; interest: Interest; isNew: boolean } | null>(null);
    const names = Object.keys(interests).sort();

    const startAdd = () => setEditing({
        name: '',
        interest: { description: '', weight: 0.5, keywords: [] },
        isNew: true,
    });
    const startEdit = (name: string) => setEditing({
        name,
        interest: { ...interests[name] },
        isNew: false,
    });

    return (
        <section className="bg-white border border-gray-200 rounded-lg">
            <header className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                <h2 className="font-semibold text-gray-900">Interests</h2>
                {names.length > 0 && (
                    <button
                        type="button"
                        onClick={startAdd}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800"
                    >
                        <Plus className="w-4 h-4" /> Add interest
                    </button>
                )}
            </header>
            <div className="p-4">
                {names.length === 0 ? (
                    <div className="text-center py-8">
                        <p className="text-sm text-gray-600 max-w-md mx-auto">
                            Add your first interest to start shaping your feed. Without one, L3 scores every post as
                            unknown-relevance.
                        </p>
                        <button
                            type="button"
                            onClick={startAdd}
                            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-gray-900 text-white text-sm rounded hover:bg-gray-800"
                        >
                            <Plus className="w-4 h-4" /> Add your first interest
                        </button>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {names.map((name) => (
                            <button
                                key={name}
                                type="button"
                                onClick={() => startEdit(name)}
                                className="text-left border border-gray-200 rounded-lg p-3 hover:border-gray-400 hover:bg-gray-50 transition"
                            >
                                <div className="font-medium text-gray-900 truncate">{name}</div>
                                <div className="text-xs text-gray-500 mt-1">
                                    {interests[name].keywords.length} keyword
                                    {interests[name].keywords.length === 1 ? '' : 's'}
                                </div>
                                <div className="text-xs text-gray-600 mt-2 line-clamp-2">
                                    {interests[name].description}
                                </div>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {editing && (
                <InterestEditor
                    initial={editing}
                    existingNames={names.filter((n) => n !== editing.name)}
                    onSave={async (name, body) => {
                        const res = await onPut(name, body);
                        if (res.ok) setEditing(null);
                        return res;
                    }}
                    onDelete={async (name) => {
                        const res = await onDelete(name);
                        if (res.ok) setEditing(null);
                        return res;
                    }}
                    onCancel={() => setEditing(null)}
                />
            )}
        </section>
    );
}

function InterestEditor({
    initial,
    existingNames,
    onSave,
    onDelete,
    onCancel,
}: {
    initial: { name: string; interest: Interest; isNew: boolean };
    existingNames: string[];
    onSave: (name: string, body: Interest) => Promise<{ ok: true } | { ok: false; error: string }>;
    onDelete: (name: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    onCancel: () => void;
}) {
    const [name, setName] = useState(initial.name);
    const [description, setDescription] = useState(initial.interest.description);
    const [keywords, setKeywords] = useState<string[]>(initial.interest.keywords);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState(false);

    const nameValid = NAME_RE.test(name);
    const nameCollision = initial.isNew && existingNames.includes(name);
    const descValid = description.trim().length > 0 && description.length <= 2000;
    const canSave = nameValid && !nameCollision && descValid && !busy;

    const doSave = async () => {
        if (!canSave) return;
        setBusy(true);
        setError(null);
        const res = await onSave(name, { description, weight: initial.interest.weight, keywords });
        if (!res.ok) setError(res.error);
        setBusy(false);
    };

    const doDelete = async () => {
        setBusy(true);
        setError(null);
        const res = await onDelete(initial.name);
        if (!res.ok) setError(res.error);
        setBusy(false);
    };

    return (
        <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-4 overflow-y-auto">
            <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl my-8">
                <header className="px-5 py-3 border-b border-gray-200 flex items-center justify-between">
                    <h3 className="font-semibold text-gray-900">
                        {initial.isNew ? 'New interest' : `Edit: ${initial.name}`}
                    </h3>
                    <button type="button" onClick={onCancel} className="text-gray-400 hover:text-gray-600">
                        <X className="w-5 h-5" />
                    </button>
                </header>
                <div className="p-5 space-y-4">
                    <div>
                        <label htmlFor="interest-name" className="block text-sm font-medium text-gray-800 mb-1">
                            Name
                        </label>
                        <input
                            id="interest-name"
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            disabled={!initial.isNew}
                            placeholder="e.g. ai-safety"
                            className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm disabled:bg-gray-50 disabled:text-gray-500"
                        />
                        {!nameValid && name.length > 0 && (
                            <p className="text-xs text-red-600 mt-1">
                                1–64 chars, letters/digits/space/_/-, must start with a letter or digit
                            </p>
                        )}
                        {nameCollision && (
                            <p className="text-xs text-red-600 mt-1">An interest named &quot;{name}&quot; already exists</p>
                        )}
                    </div>
                    <div>
                        <label htmlFor="interest-desc" className="block text-sm font-medium text-gray-800 mb-1">
                            Description
                        </label>
                        <textarea
                            id="interest-desc"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            rows={5}
                            maxLength={2000}
                            placeholder="What this interest is about — this text goes to the L3 model verbatim."
                            className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                        />
                        <p className="text-xs text-gray-500 mt-1">{description.length} / 2000</p>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-800 mb-1">Keywords</label>
                        <ChipInput
                            value={keywords}
                            onChange={setKeywords}
                            placeholder="Add keyword and press Enter"
                            maxItemLength={100}
                        />
                    </div>
                    {error && <div className="text-sm text-red-600">{error}</div>}
                </div>
                <footer className="px-5 py-3 border-t border-gray-200 flex items-center justify-between">
                    <div>
                        {!initial.isNew && !confirmDelete && (
                            <button
                                type="button"
                                onClick={() => setConfirmDelete(true)}
                                disabled={busy}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-red-700 border border-red-200 rounded hover:bg-red-50 disabled:opacity-40"
                            >
                                <Trash2 className="w-4 h-4" /> Delete
                            </button>
                        )}
                        {confirmDelete && (
                            <div className="flex items-center gap-2">
                                <p className="text-xs text-gray-700">
                                    Delete interest <span className="font-mono">{initial.name}</span>? Its description
                                    ({description.length} chars) will be removed. This can&apos;t be undone.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => void doDelete()}
                                    disabled={busy}
                                    className="px-3 py-1.5 text-sm bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-40"
                                >
                                    Delete
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmDelete(false)}
                                    className="px-3 py-1.5 text-sm text-gray-700 border border-gray-300 rounded hover:bg-gray-50"
                                >
                                    Cancel
                                </button>
                            </div>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={onCancel}
                            disabled={busy}
                            className="px-3 py-1.5 text-sm text-gray-700 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => void doSave()}
                            disabled={!canSave}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800 disabled:opacity-40"
                        >
                            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            {busy ? 'Saving…' : initial.isNew ? 'Create' : 'Save'}
                        </button>
                    </div>
                </footer>
            </div>
        </div>
    );
}

// ─── Threshold ───────────────────────────────────────────────

function ThresholdPanel({
    entry,
    value,
    onSaved,
}: {
    entry: AllowlistEntry;
    value: number;
    onSaved: () => void;
}) {
    const [draft, setDraft] = useState(value);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = Math.abs(draft - value) > 1e-6;

    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await getApiClient().patchConfig(entry.path, draft);
            if (!res.ok) {
                setError(res.message ?? res.error ?? 'Save failed');
            } else {
                onSaved();
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Network error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="bg-white border border-gray-200 rounded-lg">
            <header className="px-4 py-3 border-b border-gray-200">
                <h2 className="font-semibold text-gray-900">Relevance threshold</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                    L3 scores below this value are quarantined instead of shown in the feed.
                </p>
            </header>
            <div className="p-4 space-y-3">
                <div className="flex items-center gap-4">
                    <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={draft}
                        onChange={(e) => setDraft(Number(e.target.value))}
                        className="flex-1"
                    />
                    <span className="font-mono text-sm w-12 text-right">{draft.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-xs text-gray-500">
                    <span>lenient</span>
                    <span>strict</span>
                </div>
                {error && <div className="text-sm text-red-600">{error}</div>}
                <div className="flex items-center justify-end gap-2">
                    <button
                        type="button"
                        onClick={() => setDraft(value)}
                        disabled={!dirty || busy}
                        className="px-3 py-1.5 text-sm text-gray-700 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40"
                    >
                        Discard
                    </button>
                    <button
                        type="button"
                        onClick={() => void save()}
                        disabled={!dirty || busy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800 disabled:opacity-40"
                    >
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        {busy ? 'Saving…' : 'Save'}
                    </button>
                </div>
            </div>
        </section>
    );
}

// ─── Dry-run preview ─────────────────────────────────────────

function DryRunPanel() {
    const [text, setText] = useState('');
    const [result, setResult] = useState<DryRunResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const run = async () => {
        if (!text.trim() || busy) return;
        setBusy(true);
        setError(null);
        try {
            const r = await getApiClient().dryRunFilter({ text });
            setResult(r);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Dry-run failed');
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="bg-white border border-gray-200 rounded-lg">
            <header className="px-4 py-3 border-b border-gray-200">
                <h2 className="font-semibold text-gray-900">Try a post</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                    Paste text and preview the filter verdict. Dedup is skipped. Nothing is saved.
                </p>
            </header>
            <div className="p-4 space-y-3">
                <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    rows={4}
                    maxLength={10000}
                    placeholder="Paste post text…"
                    className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm font-mono"
                />
                <div className="flex items-center justify-between">
                    <span className="text-xs text-gray-500">{text.length} / 10 000</span>
                    <button
                        type="button"
                        onClick={() => void run()}
                        disabled={!text.trim() || busy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800 disabled:opacity-40"
                    >
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                        {busy ? 'Running…' : 'Dry-run'}
                    </button>
                </div>
                {error && <div className="text-sm text-red-600">{error}</div>}
                {result && <DryRunReport result={result} />}
            </div>
        </section>
    );
}

function DryRunReport({ result }: { result: DryRunResult }) {
    const verdictLabel: Record<DryRunResult['verdict'], string> = {
        shown: '✓ would appear in feed',
        quarantined: 'would be quarantined',
        dropped_l1: 'dropped at L1',
        dropped_l2: 'dropped at L2',
        errored: 'LLM or validation error',
    };
    const verdictClass: Record<DryRunResult['verdict'], string> = {
        shown: 'text-green-700 bg-green-50 border-green-200',
        quarantined: 'text-amber-700 bg-amber-50 border-amber-200',
        dropped_l1: 'text-gray-700 bg-gray-50 border-gray-200',
        dropped_l2: 'text-gray-700 bg-gray-50 border-gray-200',
        errored: 'text-red-700 bg-red-50 border-red-200',
    };

    return (
        <div className="space-y-2 text-sm">
            <div className="space-y-1 font-mono text-xs">
                <div>
                    <span className="inline-block w-8 text-gray-500">L1:</span>{' '}
                    {result.l1.passed ? (
                        <>
                            <span className="text-green-700">PASS</span>{' '}
                            <span className="text-gray-500">
                                (lang={result.l1.language ?? 'unknown'}; dedup skipped)
                            </span>
                        </>
                    ) : (
                        <span className="text-gray-700">DROP — {result.l1.reason ?? 'unknown'}</span>
                    )}
                </div>
                <div>
                    <span className="inline-block w-8 text-gray-500">L2:</span>{' '}
                    {result.l2.attempted
                        ? result.l2.error
                            ? <span className="text-red-700">ERROR — {result.l2.error}</span>
                            : (
                                <span className={result.l2.passed ? 'text-green-700' : 'text-gray-700'}>
                                    {result.l2.category} (conf {result.l2.confidence?.toFixed(2)})
                                </span>
                            )
                        : <span className="text-gray-400">skipped</span>}
                </div>
                <div>
                    <span className="inline-block w-8 text-gray-500">L3:</span>{' '}
                    {result.l3.attempted
                        ? result.l3.error
                            ? <span className="text-red-700">ERROR — {result.l3.error}</span>
                            : (
                                <span>
                                    <span className="text-gray-900 font-medium">{result.l3.relevance?.toFixed(2)}</span>
                                    {result.l3.summary && (
                                        <span className="text-gray-600"> &ldquo;{result.l3.summary}&rdquo;</span>
                                    )}
                                </span>
                            )
                        : <span className="text-gray-400">skipped</span>}
                </div>
            </div>
            <div className={`inline-flex px-2 py-1 rounded border text-xs font-medium ${verdictClass[result.verdict]}`}>
                Verdict: {verdictLabel[result.verdict]}
            </div>
            <div className="text-xs text-gray-400">{result.elapsedMs} ms</div>
        </div>
    );
}
