// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — Onboarding wizard page.
 *
 * Six-step stepper driving POST /api/v1/onboarding/apply. State persists in
 * sessionStorage under a versioned key — refresh rehydrates, schema mismatch
 * restarts at Step 1. Server-side Zod is the final safety net; this page
 * also does per-step validation for UX.
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    ChevronLeft,
    ChevronRight,
    Check,
    AlertTriangle,
    User,
    Filter,
    Users,
    Brain,
    Code,
} from 'lucide-react';
import { getApiClient, ApiError, type Archetype, type ApplyResult } from '../../api/client';
import {
    EMPTY_STATE,
    loadWizardState,
    saveWizardState,
    clearWizardState,
    seedFromArchetype,
    toResolvedProfile,
    type WizardState,
} from './state';

const STEP_LABELS = [
    'Archetype',
    'Identity',
    'Topics',
    'Filters',
    'Sources',
    'Review',
];

export default function OnboardingPage() {
    const navigate = useNavigate();
    const [state, setState] = useState<WizardState>(() => loadWizardState());
    const [archetypes, setArchetypes] = useState<Archetype[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [applying, setApplying] = useState(false);
    const [applyError, setApplyError] = useState<string | null>(null);
    const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

    useEffect(() => {
        saveWizardState(state);
    }, [state]);

    useEffect(() => {
        getApiClient()
            .listArchetypes()
            .then((r) => setArchetypes(r.archetypes))
            .catch((err) => {
                setLoadError(err instanceof ApiError ? err.message : String(err));
            });
    }, []);

    const setStep = useCallback((step: WizardState['step']) => {
        setState((s) => ({ ...s, step }));
    }, []);

    const doApply = useCallback(async () => {
        setApplying(true);
        setApplyError(null);
        try {
            const result = await getApiClient().applyOnboarding(toResolvedProfile(state));
            setApplyResult(result);
            clearWizardState();
        } catch (err) {
            setApplyError(err instanceof ApiError ? err.message : String(err));
        } finally {
            setApplying(false);
        }
    }, [state]);

    if (applyResult) {
        return (
            <div className="max-w-2xl mx-auto py-12 px-4 text-center">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-green-100 mb-4">
                    <Check className="w-6 h-6 text-green-700" />
                </div>
                <h1 className="text-2xl font-semibold text-gray-900">Onboarding complete</h1>
                <p className="mt-2 text-sm text-gray-600">
                    Seeded {applyResult.seeded_counts.interests} interests,{' '}
                    {applyResult.seeded_counts.muted_keywords} muted keywords,{' '}
                    {applyResult.seeded_counts.filter_out_categories} filtered categories,{' '}
                    {applyResult.seeded_counts.source_priorities} sources.
                </p>
                {applyResult.pii_warnings.length > 0 && (
                    <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded text-left text-sm">
                        <div className="flex gap-2 items-start">
                            <AlertTriangle className="w-4 h-4 text-yellow-700 mt-0.5 shrink-0" />
                            <div>
                                <div className="font-medium text-yellow-900">PII detected in your self-description</div>
                                <ul className="mt-1 text-yellow-800 list-disc pl-5">
                                    {applyResult.pii_warnings.map((w, i) => <li key={i}>{w}</li>)}
                                </ul>
                            </div>
                        </div>
                    </div>
                )}
                <button
                    onClick={() => navigate('/feed')}
                    className="mt-6 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-medium"
                >
                    Open your feed →
                </button>
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="max-w-2xl mx-auto py-12 px-4">
                <ErrorBanner message={`Failed to load archetypes: ${loadError}`} />
            </div>
        );
    }

    if (!archetypes) {
        return <div className="max-w-2xl mx-auto py-12 px-4 text-gray-500">Loading…</div>;
    }

    return (
        <div className="max-w-3xl mx-auto py-8 px-4">
            <Stepper current={state.step} />

            {state.step === 1 && (
                <Step1Archetype
                    archetypes={archetypes}
                    selected={state.archetypeId}
                    onSelect={(a) => {
                        const next = seedFromArchetype(state, a);
                        setState({ ...next, step: 2 });
                    }}
                />
            )}
            {state.step === 2 && (
                <Step2Identity state={state} setState={setState} />
            )}
            {state.step === 3 && (
                <Step3Topics state={state} setState={setState} />
            )}
            {state.step === 4 && (
                <Step4Filters state={state} setState={setState} />
            )}
            {state.step === 5 && (
                <Step5Sources state={state} setState={setState} />
            )}
            {state.step === 6 && (
                <Step6Review
                    state={state}
                    archetypes={archetypes}
                    applying={applying}
                    error={applyError}
                    onApply={doApply}
                    onRestart={() => {
                        clearWizardState();
                        setState(EMPTY_STATE);
                    }}
                />
            )}

            <NavButtons
                step={state.step}
                canAdvance={canAdvance(state)}
                onBack={() => setStep((state.step - 1) as WizardState['step'])}
                onNext={() => setStep((state.step + 1) as WizardState['step'])}
                isFinalStep={state.step === 6}
            />

            {state.step === 1 && state.archetypeId !== null && (
                <div className="mt-4 text-xs text-gray-500 text-center">
                    Tip: choosing a different archetype here will reset your Step 3 edits.
                </div>
            )}
        </div>
    );
}

function canAdvance(s: WizardState): boolean {
    switch (s.step) {
        case 1:
            return s.archetypeId !== null;
        case 2:
            return s.selfDescription.length <= 500;
        case 3:
        case 4:
        case 5:
            return true;
        default:
            return true;
    }
}

// ─────────────────────────────────────────────────────────────────────────
// Stepper + nav
// ─────────────────────────────────────────────────────────────────────────

function Stepper({ current }: { current: number }) {
    return (
        <ol className="flex items-center gap-2 text-xs mb-8">
            {STEP_LABELS.map((label, idx) => {
                const n = idx + 1;
                const active = n === current;
                const done = n < current;
                return (
                    <li key={label} className="flex items-center gap-2">
                        <span
                            className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-medium ${
                                active
                                    ? 'bg-blue-600 text-white'
                                    : done
                                        ? 'bg-green-600 text-white'
                                        : 'bg-gray-200 text-gray-600'
                            }`}
                        >
                            {done ? <Check className="w-3 h-3" /> : n}
                        </span>
                        <span className={active ? 'font-medium text-gray-900' : 'text-gray-500'}>
                            {label}
                        </span>
                        {n < STEP_LABELS.length && <span className="text-gray-300 mx-1">›</span>}
                    </li>
                );
            })}
        </ol>
    );
}

function NavButtons({
    step,
    canAdvance: canGo,
    onBack,
    onNext,
    isFinalStep,
}: {
    step: number;
    canAdvance: boolean;
    onBack: () => void;
    onNext: () => void;
    isFinalStep: boolean;
}) {
    if (isFinalStep) return null; // Step 6 has its own Apply button
    return (
        <div className="flex justify-between mt-8 pt-6 border-t border-gray-200">
            <button
                onClick={onBack}
                disabled={step === 1}
                className="flex items-center gap-1 px-4 py-2 text-sm text-gray-700 disabled:text-gray-300"
            >
                <ChevronLeft className="w-4 h-4" /> Back
            </button>
            <button
                onClick={onNext}
                disabled={!canGo}
                className="flex items-center gap-1 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white rounded text-sm font-medium"
            >
                Next <ChevronRight className="w-4 h-4" />
            </button>
        </div>
    );
}

function ErrorBanner({ message }: { message: string }) {
    return (
        <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-800 flex gap-2 items-start">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{message}</span>
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// Step 1 — Archetype
// ─────────────────────────────────────────────────────────────────────────

function Step1Archetype({
    archetypes,
    selected,
    onSelect,
}: {
    archetypes: Archetype[];
    selected: string | null;
    onSelect: (a: Archetype) => void;
}) {
    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">Choose a starting point</h1>
            <p className="mt-2 text-sm text-gray-600">
                Pick the archetype closest to how you want to use OpenAlter. You can edit
                every field in the next steps.
            </p>
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
                {archetypes.map((a) => (
                    <button
                        key={a.id}
                        onClick={() => onSelect(a)}
                        className={`text-left p-4 border rounded-lg transition ${
                            selected === a.id
                                ? 'border-blue-500 bg-blue-50'
                                : 'border-gray-200 hover:border-gray-300 bg-white'
                        }`}
                    >
                        <div className="flex items-start gap-3">
                            <span className="text-2xl">{a.icon}</span>
                            <div className="flex-1">
                                <div className="font-medium text-gray-900">{a.display_name}</div>
                                <div className="text-sm text-gray-600 mt-1">{a.description}</div>
                            </div>
                        </div>
                    </button>
                ))}
            </div>
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// Step 2 — Identity + persona
// ─────────────────────────────────────────────────────────────────────────

function Step2Identity({
    state,
    setState,
}: {
    state: WizardState;
    setState: React.Dispatch<React.SetStateAction<WizardState>>;
}) {
    const tooLong = state.selfDescription.length > 500;
    return (
        <div className="space-y-5">
            <div>
                <h1 className="text-2xl font-semibold text-gray-900">Your identity</h1>
                <p className="mt-2 text-sm text-gray-600">
                    How the L3 ranker talks about you. Displayed in audit logs.
                </p>
            </div>

            <label className="block">
                <span className="block text-sm font-medium text-gray-700 mb-1">
                    Display name <span className="text-gray-400">(optional)</span>
                </span>
                <input
                    type="text"
                    value={state.identityName}
                    onChange={(e) => setState({ ...state, identityName: e.target.value })}
                    maxLength={80}
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                    placeholder="Alex"
                />
            </label>

            <label className="block">
                <span className="block text-sm font-medium text-gray-700 mb-1">
                    Self-description{' '}
                    <span className={`text-xs ${tooLong ? 'text-red-600' : 'text-gray-400'}`}>
                        ({state.selfDescription.length} / 500)
                    </span>
                </span>
                <textarea
                    value={state.selfDescription}
                    onChange={(e) => setState({ ...state, selfDescription: e.target.value })}
                    rows={5}
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm font-mono"
                />
                <p className="mt-1 text-xs text-gray-500">
                    Fed into the L3 prompt so the ranker knows what to prioritise.
                    Avoid including emails, phone numbers, or other PII — they get flagged.
                </p>
            </label>
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// Step 3 — Topics
// ─────────────────────────────────────────────────────────────────────────

function Step3Topics({
    state,
    setState,
}: {
    state: WizardState;
    setState: React.Dispatch<React.SetStateAction<WizardState>>;
}) {
    const setWeight = (idx: number, w: number) => {
        const topics = state.topics.map((t, i) => (i === idx ? { ...t, weight: w } : t));
        setState({ ...state, topics });
    };
    const remove = (idx: number) => {
        setState({ ...state, topics: state.topics.filter((_, i) => i !== idx) });
    };

    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">Topics of interest</h1>
            <p className="mt-2 text-sm text-gray-600">
                The L3 ranker uses these as your areas of focus. Adjust weights or drop
                any that don't fit. You can add more later in Filters.
            </p>
            {state.topics.length === 0 && (
                <div className="mt-6 p-4 bg-gray-50 border border-gray-200 rounded text-sm text-gray-600">
                    No topics seeded. You can add them later in the Filters page.
                </div>
            )}
            <ul className="mt-6 space-y-3">
                {state.topics.map((t, i) => (
                    <li key={t.id} className="p-4 border border-gray-200 rounded">
                        <div className="flex items-start gap-3">
                            <div className="flex-1">
                                <div className="font-mono text-sm text-gray-900">{t.id}</div>
                                <div className="text-sm text-gray-600 mt-1">{t.description}</div>
                                {t.keywords.length > 0 && (
                                    <div className="mt-2 flex flex-wrap gap-1">
                                        {t.keywords.map((k) => (
                                            <span
                                                key={k}
                                                className="px-1.5 py-0.5 bg-gray-100 rounded text-xs text-gray-600"
                                            >
                                                {k}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <button
                                onClick={() => remove(i)}
                                className="text-xs text-red-600 hover:text-red-800"
                            >
                                Remove
                            </button>
                        </div>
                        <div className="mt-3 flex items-center gap-2">
                            <span className="text-xs text-gray-600">Weight</span>
                            <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.1}
                                value={t.weight}
                                onChange={(e) => setWeight(i, parseFloat(e.target.value))}
                                className="flex-1"
                            />
                            <span className="text-xs text-gray-700 w-8 text-right">
                                {t.weight.toFixed(1)}
                            </span>
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// Step 4 — Filters (muted keywords + filter-out categories)
// ─────────────────────────────────────────────────────────────────────────

function Step4Filters({
    state,
    setState,
}: {
    state: WizardState;
    setState: React.Dispatch<React.SetStateAction<WizardState>>;
}) {
    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-2xl font-semibold text-gray-900">Filters</h1>
                <p className="mt-2 text-sm text-gray-600">
                    Content you never want to see. Merged with any existing filters.
                </p>
            </div>

            <StringListEditor
                label="Blocked patterns (L1 muted keywords)"
                helper="Drop a post containing any of these before it reaches L2."
                maxItems={5}
                values={state.blockedPatterns}
                onChange={(v) => setState({ ...state, blockedPatterns: v })}
            />

            <StringListEditor
                label="Anti-preferences (L2 filter-out categories)"
                helper="Broad categories — e.g. 'celebrity gossip', 'crypto pump'."
                maxItems={10}
                values={state.antiPreferences}
                onChange={(v) => setState({ ...state, antiPreferences: v })}
            />

            <div>
                <span className="block text-sm font-medium text-gray-700 mb-2">Tone</span>
                <div className="flex gap-2 flex-wrap">
                    {(['serious', 'casual', 'technical', 'mixed'] as const).map((t) => (
                        <button
                            key={t}
                            onClick={() => setState({ ...state, tone: t })}
                            className={`px-3 py-1.5 text-sm rounded border ${
                                state.tone === t
                                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                                    : 'border-gray-300 text-gray-700'
                            }`}
                        >
                            {t}
                        </button>
                    ))}
                </div>
                <p className="mt-1 text-xs text-gray-500">
                    Feeds a small communication-values fragment into the L3 prompt.
                </p>
            </div>
        </div>
    );
}

function StringListEditor({
    label,
    helper,
    maxItems,
    values,
    onChange,
}: {
    label: string;
    helper: string;
    maxItems: number;
    values: string[];
    onChange: (v: string[]) => void;
}) {
    const [draft, setDraft] = useState('');
    const add = () => {
        const v = draft.trim();
        if (!v || values.includes(v) || values.length >= maxItems) return;
        onChange([...values, v]);
        setDraft('');
    };
    return (
        <div>
            <span className="block text-sm font-medium text-gray-700 mb-1">{label}</span>
            <p className="text-xs text-gray-500 mb-2">{helper}</p>
            <div className="flex gap-2">
                <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); add(); }
                    }}
                    disabled={values.length >= maxItems}
                    className="flex-1 border border-gray-300 rounded px-3 py-1.5 text-sm"
                    placeholder={values.length >= maxItems ? `Max ${maxItems}` : 'Type and press Enter'}
                />
                <button
                    type="button"
                    onClick={add}
                    disabled={!draft.trim() || values.length >= maxItems}
                    className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-sm rounded"
                >
                    Add
                </button>
            </div>
            {values.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                    {values.map((v, i) => (
                        <li
                            key={v}
                            className="flex items-center gap-1 px-2 py-1 bg-gray-100 rounded text-xs"
                        >
                            <span>{v}</span>
                            <button
                                onClick={() => onChange(values.filter((_, j) => j !== i))}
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

// ─────────────────────────────────────────────────────────────────────────
// Step 5 — Sources
// ─────────────────────────────────────────────────────────────────────────

function Step5Sources({
    state,
    setState,
}: {
    state: WizardState;
    setState: React.Dispatch<React.SetStateAction<WizardState>>;
}) {
    const remove = (idx: number) => {
        setState({ ...state, preferredSources: state.preferredSources.filter((_, i) => i !== idx) });
    };
    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">Preferred sources</h1>
            <p className="mt-2 text-sm text-gray-600">
                Accounts or lists the L3 ranker should boost. Add more later in Sources.
            </p>
            {state.preferredSources.length === 0 ? (
                <div className="mt-6 p-4 bg-gray-50 border border-gray-200 rounded text-sm text-gray-600">
                    No preferred sources seeded. You can add them in the Sources page.
                </div>
            ) : (
                <ul className="mt-6 space-y-2">
                    {state.preferredSources.map((s, i) => (
                        <li
                            key={`${s.platform}-${s.source_id}`}
                            className="flex items-center justify-between p-3 border border-gray-200 rounded"
                        >
                            <div className="min-w-0">
                                <div className="font-medium text-sm text-gray-900 truncate">{s.name}</div>
                                <div className="text-xs text-gray-500 font-mono">
                                    {s.platform} · {s.source_type} · priority={s.priority} · boost={s.boost.toFixed(2)}
                                </div>
                            </div>
                            <button
                                onClick={() => remove(i)}
                                className="text-xs text-red-600 hover:text-red-800 ml-3"
                            >
                                Remove
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────
// Step 6 — Review
//
// Field-coverage map (ResolvedProfile → card):
//   archetype_id              → ArchetypeBlock (resolved to display_name + description)
//   identity_name             → IdentityCard "Display name"
//   self_description          → IdentityCard self-description <pre>
//   topics[].id               → TopicsCard mono line
//   topics[].description      → TopicsCard description
//   topics[].weight           → TopicsCard weight bar + numeric
//   topics[].keywords         → TopicsCard chip row
//   anti_preferences          → FiltersCard "Anti-preferences (L2)"
//   blocked_patterns          → FiltersCard "Blocked patterns (L1)"
//   tone                      → FiltersCard tone pill
//   preferred_sources[].name         → SourcesCard heading
//   preferred_sources[].platform     → SourcesCard mono sub-line
//   preferred_sources[].source_type  → SourcesCard mono sub-line
//   preferred_sources[].priority     → SourcesCard mono sub-line
//   preferred_sources[].boost        → SourcesCard mono sub-line
//
// skipped from card: preferred_sources[].source_id (technical handle; used as
//   React list key only — visible in raw JSON <details> section).
// ─────────────────────────────────────────────────────────────────────────

function Step6Review({
    state,
    archetypes,
    applying,
    error,
    onApply,
    onRestart,
}: {
    state: WizardState;
    archetypes: Archetype[];
    applying: boolean;
    error: string | null;
    onApply: () => void;
    onRestart: () => void;
}) {
    const archetype = archetypes.find((a) => a.id === state.archetypeId) ?? null;
    const profile = toResolvedProfile(state);
    const json = JSON.stringify(profile, null, 2);

    if (archetype === null) {
        return (
            <div className="bg-red-50 border border-red-200 text-red-900 p-4 rounded-lg flex gap-3 items-start">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="flex-1">
                    <div className="font-semibold">Invalid archetype in wizard state</div>
                    <p className="mt-1 text-sm">
                        This session is corrupt — the stored archetype id{' '}
                        <code className="bg-red-100 px-1 rounded">{state.archetypeId ?? 'null'}</code>{' '}
                        doesn't match any loaded archetype. Please restart onboarding.
                    </p>
                    <button
                        onClick={onRestart}
                        className="mt-3 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-sm font-medium"
                    >
                        Restart onboarding
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <ReviewHeader />

            <ArchetypeBlock archetype={archetype} />

            <ImpactStrip state={state} />

            <div className="grid gap-4 md:grid-cols-2">
                <IdentityCard state={state} />
                <TopicsCard state={state} />
                <FiltersCard state={state} />
                <SourcesCard state={state} />
            </div>

            <RawPayloadDetails json={json} />

            {error && <ErrorBanner message={error} />}

            <div className="flex justify-end gap-3 pt-2">
                <button
                    onClick={onApply}
                    disabled={applying}
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white rounded text-sm font-medium"
                >
                    {applying ? 'Applying…' : 'Apply'}
                </button>
            </div>
        </div>
    );
}

function ReviewHeader() {
    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">Review and apply</h1>
            <p className="mt-2 text-sm text-gray-600">
                This writes operator.yaml, filters.yaml, and source_priorities. Backups are taken.
                No scraping starts yet.
            </p>
        </div>
    );
}

function ArchetypeBlock({ archetype }: { archetype: Archetype }) {
    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4 flex items-start gap-4">
            <span className="text-4xl leading-none shrink-0">{archetype.icon}</span>
            <div className="min-w-0">
                <h2 className="text-lg font-semibold text-gray-900">{archetype.display_name}</h2>
                <p className="mt-1 text-sm text-gray-600">{archetype.description}</p>
            </div>
        </div>
    );
}

function ImpactStrip({ state }: { state: WizardState }) {
    const cells: Array<{ count: number; label: string; stage: string }> = [
        { count: state.topics.length, label: 'topics', stage: 'L3 ranker' },
        { count: state.blockedPatterns.length, label: 'blocked', stage: 'L1 prefilter' },
        { count: state.antiPreferences.length, label: 'anti-prefs', stage: 'L2 classifier' },
        { count: state.preferredSources.length, label: 'sources', stage: 'L3 scoring' },
    ];
    return (
        <div className="bg-indigo-50 rounded-xl border border-indigo-100 p-4 grid grid-cols-2 md:grid-cols-4 gap-4">
            {cells.map((c) => (
                <div key={c.label}>
                    <div className="text-2xl font-semibold text-gray-900 leading-none">{c.count}</div>
                    <div className="mt-1 text-sm text-gray-900">{c.label}</div>
                    <div className="mt-0.5 text-[10px] uppercase tracking-wider text-indigo-600">
                        {c.stage}
                    </div>
                </div>
            ))}
        </div>
    );
}

function CardShell({
    icon,
    title,
    children,
}: {
    icon: React.ReactNode;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-gray-900 mb-3">
                <span className="text-gray-500">{icon}</span>
                <span>{title}</span>
            </div>
            {children}
        </div>
    );
}

function BenignEmpty({ children }: { children: React.ReactNode }) {
    return <div className="text-gray-500 bg-gray-50 p-3 rounded text-xs">{children}</div>;
}

function AttentionEmpty({ children }: { children: React.ReactNode }) {
    return (
        <div className="text-amber-800 bg-amber-50 border border-amber-200 p-3 rounded text-xs">
            {children}
        </div>
    );
}

function IdentityCard({ state }: { state: WizardState }) {
    const name = state.identityName.trim();
    const desc = state.selfDescription;
    return (
        <CardShell icon={<User className="w-4 h-4" />} title="Identity">
            <div className="space-y-3">
                <div>
                    <div className="text-xs text-gray-500 mb-1">Display name</div>
                    {name ? (
                        <div className="text-sm text-gray-900">{name}</div>
                    ) : (
                        <BenignEmpty>— no name set, audit logs will omit it.</BenignEmpty>
                    )}
                </div>
                <div>
                    <div className="text-xs text-gray-500 mb-1 flex items-center gap-2">
                        <span>Self-description</span>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                            {desc.length}/500
                        </span>
                    </div>
                    {desc ? (
                        <pre className="font-mono text-sm bg-gray-50 p-3 rounded whitespace-pre-wrap break-words text-gray-800">
                            {desc}
                        </pre>
                    ) : (
                        <BenignEmpty>Empty — L3 ranker will use defaults.</BenignEmpty>
                    )}
                </div>
            </div>
        </CardShell>
    );
}

function TopicsCard({ state }: { state: WizardState }) {
    return (
        <CardShell icon={<Brain className="w-4 h-4" />} title="Topics">
            {state.topics.length === 0 ? (
                <AttentionEmpty>
                    No topics seeded — L3 ranker will fall back to archetype defaults. Add in Step 3 ←
                </AttentionEmpty>
            ) : (
                <ul className="space-y-3">
                    {state.topics.map((t) => (
                        <li key={t.id}>
                            <div className="flex items-start gap-2">
                                <div className="flex-1 min-w-0">
                                    <div className="font-mono text-xs text-gray-900">{t.id}</div>
                                    <div className="text-xs text-gray-600 mt-0.5">{t.description}</div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <div className="h-1.5 bg-gray-100 rounded-full w-20 overflow-hidden">
                                        <div
                                            className="h-full bg-indigo-500 rounded-full"
                                            style={{ width: `${Math.round(t.weight * 100)}%` }}
                                        />
                                    </div>
                                    <span className="text-[10px] text-gray-600 w-6 text-right">
                                        {t.weight.toFixed(1)}
                                    </span>
                                </div>
                            </div>
                            {t.keywords.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1">
                                    {t.keywords.map((k) => (
                                        <span
                                            key={k}
                                            className="px-2 py-0.5 bg-gray-100 rounded text-xs text-gray-700"
                                        >
                                            {k}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </CardShell>
    );
}

function ChipList({ values }: { values: string[] }) {
    return (
        <ul className="flex flex-wrap gap-1">
            {values.map((v) => (
                <li key={v} className="px-2 py-0.5 bg-gray-100 rounded text-xs text-gray-700">
                    {v}
                </li>
            ))}
        </ul>
    );
}

function FiltersCard({ state }: { state: WizardState }) {
    return (
        <CardShell icon={<Filter className="w-4 h-4" />} title="Filters">
            <div className="grid gap-3 sm:grid-cols-2">
                <div>
                    <div className="text-xs text-gray-500 mb-1.5">Blocked patterns (L1)</div>
                    {state.blockedPatterns.length === 0 ? (
                        <AttentionEmpty>
                            No L1 prefilter — all posts reach L2. Add in Step 4 ←
                        </AttentionEmpty>
                    ) : (
                        <ChipList values={state.blockedPatterns} />
                    )}
                </div>
                <div>
                    <div className="text-xs text-gray-500 mb-1.5">Anti-preferences (L2)</div>
                    {state.antiPreferences.length === 0 ? (
                        <AttentionEmpty>
                            No L2 negative categories — broad topics pass through. Add in Step 4 ←
                        </AttentionEmpty>
                    ) : (
                        <ChipList values={state.antiPreferences} />
                    )}
                </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
                <span className="text-xs text-gray-500">Tone</span>
                <span className="px-2 py-0.5 text-xs rounded border bg-blue-50 text-blue-700 border-blue-200">
                    {state.tone}
                </span>
            </div>
        </CardShell>
    );
}

function SourcesCard({ state }: { state: WizardState }) {
    return (
        <CardShell icon={<Users className="w-4 h-4" />} title="Preferred sources">
            {state.preferredSources.length === 0 ? (
                <BenignEmpty>No preferred sources — feed runs on topic match only.</BenignEmpty>
            ) : (
                <ul className="space-y-2">
                    {state.preferredSources.map((s) => (
                        <li key={`${s.platform}-${s.source_id}`}>
                            <div className="text-sm text-gray-900 font-medium truncate">{s.name}</div>
                            <div className="text-[11px] text-gray-500 font-mono">
                                {s.platform} · {s.source_type} · priority={s.priority} · boost=
                                {s.boost.toFixed(2)}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </CardShell>
    );
}

function RawPayloadDetails({ json }: { json: string }) {
    return (
        <details className="group bg-white rounded-lg border border-gray-200 p-4">
            <summary className="flex items-center gap-2 cursor-pointer text-sm text-gray-700 hover:text-gray-900 list-none">
                <ChevronRight className="w-4 h-4 transition-transform group-open:rotate-90" />
                <Code className="w-4 h-4" />
                <span>Raw payload</span>
                <span className="ml-1 text-xs text-gray-500">
                    Exact JSON sent to POST /api/v1/onboarding/apply
                </span>
            </summary>
            <pre className="mt-3 bg-gray-900 text-gray-100 text-xs p-4 rounded overflow-x-auto">
                {json}
            </pre>
        </details>
    );
}
