// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Onboarding wizard page.
 *
 * Six-step stepper driving POST /api/v1/onboarding/apply, with per-path
 * routing for the three setup flows (skip / import / categories). State
 * persists in sessionStorage under a versioned key — refresh rehydrates,
 * schema mismatch restarts at Step 1. Server-side Zod is the final safety
 * net; this page also does per-step validation for UX.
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
import {
    getApiClient,
    ApiError,
    type Archetype,
    type ApplyResult,
    type ArchetypeSource,
    type ImportedYaml,
    type ImportSourceLabel,
} from '../../api/client';
import {
    EMPTY_STATE,
    loadWizardState,
    saveWizardState,
    clearWizardState,
    seedFromBlank,
    toResolvedProfile,
    type WizardState,
} from './state';
import { PathPicker } from './PathPicker';
import { ImportFlow } from './ImportFlow';
import { CategoryPicker } from './CategoryPicker';
import { TopicAggregator } from './TopicAggregator';
import { ImportReview } from './ImportReview';
import { importedToResolvedProfile } from '../../lib/import-mapper';
import {
    mergeAntiPreferences,
    mergeBlockedPatterns,
    mergePreferredSources,
    mergeTone,
    mergeTopicsFromCategories,
} from '../../lib/category-merger';

/**
 * Stepper labels per path. Path A is a short flow (Start → Sources →
 * Review), Path B and C share the full 6-step shape with Step 3 reused
 * for either ImportReview (B) or TopicAggregator (C).
 */
function stepperLabelsFor(path: WizardState['path']): string[] {
    if (path === 'A') return ['Start', 'Sources', 'Review'];
    if (path === 'B') return ['Start', 'Identity', 'Import review', 'Filters', 'Sources', 'Review'];
    return ['Start', 'Identity', 'Topics', 'Filters', 'Sources', 'Review'];
}

/** Map state.step to the position in the visible stepper for the path. */
function visibleStepIndexFor(state: WizardState): number {
    if (state.path === 'A') {
        // Internal steps 1, 5, 6 → visible 1, 2, 3.
        if (state.step === 1) return 1;
        if (state.step === 5) return 2;
        if (state.step === 6) return 3;
        return 1;
    }
    return state.step;
}

/** Compute the next internal step number for the wizard. */
function nextStep(state: WizardState): WizardState['step'] {
    if (state.path === 'A') {
        if (state.step === 1) return 5;
        if (state.step === 5) return 6;
        return state.step;
    }
    if (state.step < 6) return (state.step + 1) as WizardState['step'];
    return state.step;
}

function prevStep(state: WizardState): WizardState['step'] {
    if (state.path === 'A') {
        if (state.step === 6) return 5;
        if (state.step === 5) return 1;
        return 1;
    }
    if (state.step > 1) return (state.step - 1) as WizardState['step'];
    return 1;
}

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
                <h1 className="text-2xl font-semibold text-gray-900">OpenAlter is set up</h1>
                <p className="mt-2 text-sm text-gray-600">
                    We seeded your filter with{' '}
                    {applyResult.seeded_counts.interests} topics,{' '}
                    {applyResult.seeded_counts.source_priorities} sources, and
                    your anti-spam settings. Your first scrape cycle will start
                    within a minute — once it's done, you'll see your feed.
                </p>
                <ul className="mt-4 text-left text-xs text-gray-600 space-y-1.5 max-w-md mx-auto">
                    <li>
                        <span className="text-gray-900">•</span> The first
                        cycle pulls posts from your sources. It can take 5–15
                        minutes depending on how many you added.
                    </li>
                    <li>
                        <span className="text-gray-900">•</span> The first
                        day's feed is OpenAlter's best guess. Use thumbs up /
                        thumbs down on posts to teach it what hits — by day 5
                        the filter gets noticeably sharper.
                    </li>
                    <li>
                        <span className="text-gray-900">•</span> Anything looks
                        wrong? The Filters page lets you tune everything
                        without re-doing setup.
                    </li>
                </ul>
                {applyResult.pii_warnings.length > 0 && (
                    <div className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded text-left text-sm">
                        <div className="flex gap-2 items-start">
                            <AlertTriangle className="w-4 h-4 text-yellow-700 mt-0.5 shrink-0" />
                            <div>
                                <div className="font-medium text-yellow-900">
                                    We removed personal info from your
                                    description
                                </div>
                                <ul className="mt-1 text-yellow-800 list-disc pl-5">
                                    {applyResult.pii_warnings.map((w, i) => (
                                        <li key={i}>{w}</li>
                                    ))}
                                </ul>
                                <p className="mt-1 text-xs text-yellow-800">
                                    Your filter doesn't need them to work.
                                </p>
                            </div>
                        </div>
                    </div>
                )}
                <button
                    onClick={() => navigate('/feed')}
                    className="mt-6 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-medium"
                >
                    Take me to my feed →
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

    function handlePathSelect(path: 'A' | 'B' | 'C') {
        if (path === 'A') {
            const blank = archetypes!.find((a) => a.id === 'blank');
            const seeded = blank
                ? seedFromBlank(state, blank)
                : { ...state, path: 'A' as const };
            setState({ ...seeded, step: 5 });
            return;
        }
        // For Paths B and C, render the sub-flow inside Step 1 — the
        // operator advances to Step 2 only after the sub-flow completes.
        setState({ ...state, path });
    }

    function handleImportComplete(
        imported: ImportedYaml,
        sourceLabel: ImportSourceLabel,
        scrubbedCount: number,
        truncatedCount: number,
    ) {
        // Map ImportedYaml → ResolvedProfile → wizard fields.
        const profile = importedToResolvedProfile(imported, sourceLabel);
        setState({
            ...state,
            path: 'B',
            importedProfile: imported,
            importSourceLabel: sourceLabel,
            importScrubbedCount: scrubbedCount,
            importTruncatedCount: truncatedCount,
            topics: profile.topics,
            antiPreferences: profile.anti_preferences,
            preferredSources: profile.preferred_sources,
            blockedPatterns: profile.blocked_patterns,
            tone: profile.tone,
            step: 2,
        });
    }

    function handleCategoriesContinue() {
        const selectedCats = archetypes!.filter((a) =>
            state.selectedCategoryIds.includes(a.id),
        );
        setState({
            ...state,
            topics: mergeTopicsFromCategories(selectedCats),
            antiPreferences: mergeAntiPreferences(selectedCats),
            preferredSources: mergePreferredSources(selectedCats),
            blockedPatterns: mergeBlockedPatterns(selectedCats),
            tone: mergeTone(selectedCats),
            step: 2,
        });
    }

    function handleBackToPathPicker() {
        setState({
            ...state,
            path: null,
            selectedCategoryIds: [],
            importedProfile: null,
            importSourceLabel: null,
            importScrubbedCount: 0,
            importTruncatedCount: 0,
            step: 1,
        });
    }

    return (
        <div className="max-w-3xl mx-auto py-8 px-4">
            <Stepper
                labels={stepperLabelsFor(state.path)}
                current={visibleStepIndexFor(state)}
            />

            {state.step === 1 && state.path === null && (
                <PathPicker onSelect={handlePathSelect} />
            )}
            {state.step === 1 && state.path === 'B' && state.importedProfile === null && (
                <ImportFlow
                    onComplete={handleImportComplete}
                    onFallbackToPathC={() =>
                        setState({
                            ...state,
                            path: 'C',
                            importedProfile: null,
                            importSourceLabel: null,
                            importScrubbedCount: 0,
                            importTruncatedCount: 0,
                        })
                    }
                    onCancel={handleBackToPathPicker}
                />
            )}
            {state.step === 1 && state.path === 'C' && (
                <CategoryPicker
                    categories={archetypes}
                    selected={state.selectedCategoryIds}
                    onSelectionChange={(ids) =>
                        setState({ ...state, selectedCategoryIds: ids })
                    }
                    onContinue={handleCategoriesContinue}
                    onBack={handleBackToPathPicker}
                />
            )}

            {state.step === 2 && (
                <Step2Identity state={state} setState={setState} />
            )}

            {state.step === 3 && state.path === 'B' && (
                <ImportReview
                    sourceLabel={state.importSourceLabel ?? 'other'}
                    scrubbedCount={state.importScrubbedCount}
                    truncatedCount={state.importTruncatedCount}
                    topics={state.topics}
                    onTopicsChange={(topics) => setState({ ...state, topics })}
                    antiPreferences={state.antiPreferences}
                    onAntiPreferencesChange={(antiPreferences) =>
                        setState({ ...state, antiPreferences })
                    }
                    preferredSources={state.preferredSources}
                    onPreferredSourcesChange={(preferredSources) =>
                        setState({ ...state, preferredSources })
                    }
                    tone={state.tone}
                    onToneChange={(tone) => setState({ ...state, tone })}
                    onReimport={() =>
                        setState({
                            ...state,
                            importedProfile: null,
                            importSourceLabel: null,
                            importScrubbedCount: 0,
                            importTruncatedCount: 0,
                            topics: [],
                            antiPreferences: [],
                            preferredSources: [],
                            blockedPatterns: [],
                            step: 1,
                        })
                    }
                    onFallbackToPathC={() =>
                        setState({
                            ...state,
                            path: 'C',
                            importedProfile: null,
                            importSourceLabel: null,
                            importScrubbedCount: 0,
                            importTruncatedCount: 0,
                            topics: [],
                            antiPreferences: [],
                            preferredSources: [],
                            blockedPatterns: [],
                            step: 1,
                        })
                    }
                />
            )}
            {state.step === 3 && state.path === 'C' && (
                <TopicAggregator
                    categories={archetypes.filter((a) =>
                        state.selectedCategoryIds.includes(a.id),
                    )}
                    topics={state.topics}
                    onTopicsChange={(topics) => setState({ ...state, topics })}
                />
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

            {/* Hide nav for Step 1 (PathPicker / ImportFlow / CategoryPicker
                own their own continue affordance) and Step 6 (Apply lives
                inside the review). */}
            {state.step !== 1 && state.step !== 6 && (
                <NavButtons
                    canAdvance={canAdvance(state)}
                    canGoBack={prevStep(state) !== state.step}
                    onBack={() => {
                        const prev = prevStep(state);
                        if (prev === 1) {
                            // Going back to Step 1 should also clear the path
                            // selection so PathPicker re-renders.
                            handleBackToPathPicker();
                        } else {
                            setStep(prev);
                        }
                    }}
                    onNext={() => setStep(nextStep(state))}
                />
            )}
        </div>
    );
}

const PATH_A_MIN_SOURCES = 5;

function canAdvance(s: WizardState): boolean {
    switch (s.step) {
        case 1:
            return s.path !== null;
        case 2:
            return s.selfDescription.length <= 500;
        case 3:
            return true;
        case 4:
            return true;
        case 5:
            // Path A enforces 5-source minimum; the Skip-for-now flow
            // bypasses this via a confirm dialog, not the Next button.
            if (s.path === 'A') {
                return s.preferredSources.length >= PATH_A_MIN_SOURCES;
            }
            return true;
        default:
            return true;
    }
}

// ─────────────────────────────────────────────────────────────────────────
// Stepper + nav
// ─────────────────────────────────────────────────────────────────────────

function Stepper({ labels, current }: { labels: string[]; current: number }) {
    return (
        <ol className="flex items-center gap-2 text-xs mb-8 flex-wrap">
            {labels.map((label, idx) => {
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
                        {n < labels.length && <span className="text-gray-300 mx-1">›</span>}
                    </li>
                );
            })}
        </ol>
    );
}

function NavButtons({
    canAdvance: canGo,
    canGoBack,
    onBack,
    onNext,
}: {
    canAdvance: boolean;
    canGoBack: boolean;
    onBack: () => void;
    onNext: () => void;
}) {
    return (
        <div className="flex justify-between mt-8 pt-6 border-t border-gray-200">
            <button
                onClick={onBack}
                disabled={!canGoBack}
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

// Step 1 — Archetype grid was replaced by <PathPicker /> in the spike.
// Commit 7 expands this with full Path A/B/C sub-flow components.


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
                <h1 className="text-2xl font-semibold text-gray-900">
                    Tell OpenAlter who you are
                </h1>
                <p className="mt-2 text-sm text-gray-600">
                    Both fields are optional. They help OpenAlter understand
                    context when scoring posts — like the difference between a
                    journalist reading about a topic and a practitioner working
                    in it.
                </p>
            </div>

            <label className="block">
                <span className="block text-sm font-medium text-gray-700 mb-1">
                    What should OpenAlter call you?{' '}
                    <span className="text-gray-400">(optional)</span>
                </span>
                <input
                    type="text"
                    value={state.identityName}
                    onChange={(e) =>
                        setState({ ...state, identityName: e.target.value })
                    }
                    maxLength={80}
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                    placeholder="Alex"
                />
                <p className="mt-1 text-xs text-gray-500">
                    First name or handle is fine. Max 80 characters.
                </p>
            </label>

            <label className="block">
                <span className="block text-sm font-medium text-gray-700 mb-1">
                    Briefly, what do you do or care about?{' '}
                    <span className={`text-xs ${tooLong ? 'text-red-600' : 'text-gray-400'}`}>
                        ({state.selfDescription.length} / 500)
                    </span>
                </span>
                <textarea
                    value={state.selfDescription}
                    onChange={(e) =>
                        setState({ ...state, selfDescription: e.target.value })
                    }
                    rows={5}
                    placeholder='Example: "I&apos;m a backend engineer interested in distributed systems and the policy side of AI safety."'
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                />
                <p className="mt-1 text-xs text-gray-500">
                    Optional. A sentence or two. Avoid including emails or
                    phone numbers — they get auto-removed.
                </p>
            </label>
        </div>
    );
}

// Step 3 is rendered by ImportReview (Path B) or TopicAggregator (Path C);
// Path A skips Step 3 entirely. The legacy Step3Topics has been removed.


// Step 4 — Filters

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
                <h1 className="text-2xl font-semibold text-gray-900">
                    Set your filters
                </h1>
                <p className="mt-2 text-sm text-gray-600">
                    Three things OpenAlter uses to decide what doesn't make
                    the cut. All three are pre-filled — adjust to taste.
                </p>
            </div>

            <StringListEditor
                label="Blocked phrases"
                helper="Exact phrases that automatically downrank a post when found in its text. Best for spam patterns and engagement bait you never want to see."
                placeholder='e.g. "follow for follow"'
                maxItems={15}
                values={state.blockedPatterns}
                onChange={(v) => setState({ ...state, blockedPatterns: v })}
            />

            <StringListEditor
                label="Things to avoid"
                helper="Topics, framings, or content types you don't want — in your own words. OpenAlter uses these to flag posts that match the spirit, not just exact words."
                placeholder='e.g. "engagement bait", "AI doom takes"'
                maxItems={30}
                values={state.antiPreferences}
                onChange={(v) => setState({ ...state, antiPreferences: v })}
            />

            <div>
                <span className="block text-sm font-medium text-gray-700 mb-2">
                    Tone
                </span>
                <p className="text-xs text-gray-500 mb-3">
                    Shapes how OpenAlter weighs writing style. Pick the
                    closest match — you can change it anytime.
                </p>
                <div className="flex gap-2 flex-wrap">
                    {(
                        [
                            { id: 'serious', desc: 'Substantive, low-irony' },
                            { id: 'casual', desc: 'Relaxed, friendly' },
                            { id: 'technical', desc: 'Dense, precise' },
                            { id: 'mixed', desc: 'No strong preference' },
                        ] as const
                    ).map((t) => (
                        <button
                            key={t.id}
                            onClick={() => setState({ ...state, tone: t.id })}
                            className={`text-left px-3 py-2 text-sm rounded border ${
                                state.tone === t.id
                                    ? 'border-blue-500 bg-blue-50'
                                    : 'border-gray-300'
                            }`}
                        >
                            <div
                                className={
                                    state.tone === t.id
                                        ? 'font-medium text-blue-700'
                                        : 'font-medium text-gray-900'
                                }
                            >
                                {t.id[0].toUpperCase() + t.id.slice(1)}
                            </div>
                            <div className="text-xs text-gray-600">
                                {t.desc}
                            </div>
                        </button>
                    ))}
                </div>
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
    placeholder,
}: {
    label: string;
    helper: string;
    maxItems: number;
    values: string[];
    onChange: (v: string[]) => void;
    placeholder?: string;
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
                    placeholder={
                        values.length >= maxItems
                            ? `Max ${maxItems}`
                            : placeholder ?? 'Type and press Enter'
                    }
                />
                <span className="self-center text-[10px] text-gray-400 tabular-nums">
                    {values.length}/{maxItems}
                </span>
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
    const [showSkipWarning, setShowSkipWarning] = useState(false);

    const remove = (idx: number) => {
        setState({
            ...state,
            preferredSources: state.preferredSources.filter((_, i) => i !== idx),
        });
    };

    const isPathA = state.path === 'A';
    const minRequired = isPathA ? PATH_A_MIN_SOURCES : 0;
    const count = state.preferredSources.length;
    const belowMin = isPathA && count < minRequired;

    return (
        <div>
            {isPathA ? (
                <>
                    <h1 className="text-2xl font-semibold text-gray-900">
                        Add at least a few sources to start
                    </h1>
                    <p className="mt-2 text-sm text-gray-600">
                        OpenAlter needs accounts to filter. Add 5–10 X accounts
                        you want to follow so OpenAlter has something to work
                        with. You can add more anytime later.
                    </p>
                </>
            ) : (
                <>
                    <h1 className="text-2xl font-semibold text-gray-900">
                        Sources OpenAlter will prioritize
                    </h1>
                    <p className="mt-2 text-sm text-gray-600">
                        These are accounts and publications matched to your
                        topics. OpenAlter gives them a small ranking boost so
                        their posts surface earlier. Drop anything you don't
                        want.
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                        You can add your own sources anytime in the Sources
                        page after setup.
                    </p>
                </>
            )}

            <SourceAdder
                onAdd={(src) =>
                    setState({
                        ...state,
                        preferredSources: dedupSource(state.preferredSources, src),
                    })
                }
            />

            {count > 0 && (
                <ul className="mt-4 space-y-2">
                    {state.preferredSources.map((s, i) => (
                        <li
                            key={`${s.platform}:${s.source_id}:${i}`}
                            className="flex items-center justify-between p-3 border border-gray-200 rounded"
                        >
                            <div className="min-w-0">
                                <div className="font-medium text-sm text-gray-900 truncate">
                                    {s.name}
                                </div>
                                <div className="text-xs text-gray-500 font-mono">
                                    {s.platform} · {s.priority}
                                </div>
                            </div>
                            <select
                                value={s.priority}
                                onChange={(e) =>
                                    setState({
                                        ...state,
                                        preferredSources:
                                            state.preferredSources.map((src, j) =>
                                                j === i
                                                    ? {
                                                          ...src,
                                                          priority: e.target
                                                              .value as ArchetypeSource['priority'],
                                                      }
                                                    : src,
                                            ),
                                    })
                                }
                                className="ml-3 text-xs border border-gray-300 rounded px-2 py-1"
                            >
                                <option value="high">High</option>
                                <option value="medium">Medium</option>
                                <option value="low">Low</option>
                                <option value="never_filter">Never filter</option>
                            </select>
                            <button
                                onClick={() => remove(i)}
                                aria-label="remove source"
                                className="text-gray-400 hover:text-red-600 text-lg leading-none ml-2 px-1"
                            >
                                ×
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {isPathA && (
                <div className="mt-4 flex items-center justify-between text-xs">
                    <span className="text-gray-600">
                        Added {count} of {minRequired} minimum
                    </span>
                    {belowMin && !showSkipWarning && (
                        <button
                            type="button"
                            onClick={() => setShowSkipWarning(true)}
                            className="underline text-gray-600 hover:text-gray-900"
                        >
                            Skip for now →
                        </button>
                    )}
                </div>
            )}

            {showSkipWarning && (
                <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded text-sm text-amber-900">
                    Without sources, your feed will be empty until you add
                    some. You can do that anytime from the Sources page.
                    <div className="mt-3 flex gap-2">
                        <button
                            type="button"
                            onClick={() =>
                                setState({ ...state, step: 6 })
                            }
                            className="px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded text-xs font-medium"
                        >
                            Continue anyway
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowSkipWarning(false)}
                            className="px-3 py-1.5 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 rounded text-xs font-medium"
                        >
                            Go back and add sources
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function dedupSource(
    existing: ArchetypeSource[],
    incoming: ArchetypeSource,
): ArchetypeSource[] {
    const exists = existing.some(
        (s) =>
            s.platform === incoming.platform &&
            s.source_id.toLowerCase() === incoming.source_id.toLowerCase(),
    );
    if (exists) return existing;
    return [...existing, incoming];
}

function SourceAdder({ onAdd }: { onAdd: (src: ArchetypeSource) => void }) {
    const [draft, setDraft] = useState('');

    function add() {
        const raw = draft.trim();
        if (!raw) return;
        const handle = raw.startsWith('@') ? raw.slice(1) : raw;
        if (!handle) return;
        const src: ArchetypeSource = {
            platform: 'x',
            source_type: 'account',
            source_id: handle,
            name: handle,
            priority: 'high',
            boost: 0.1,
        };
        onAdd(src);
        setDraft('');
    }

    return (
        <div className="mt-6 flex gap-2">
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
                placeholder="@handle"
                className="flex-1 border border-gray-300 rounded px-3 py-2 text-sm font-mono"
            />
            <button
                type="button"
                onClick={add}
                disabled={!draft.trim()}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 disabled:opacity-50 text-sm rounded"
            >
                Add
            </button>
        </div>
    );
}

// Step 6 — Review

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
    const profile = toResolvedProfile(state);
    const json = JSON.stringify(profile, null, 2);

    if (state.path === null) {
        return (
            <div className="bg-red-50 border border-red-200 text-red-900 p-4 rounded-lg flex gap-3 items-start">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="flex-1">
                    <div className="font-semibold">No setup path selected</div>
                    <p className="mt-1 text-sm">
                        This session looks half-finished. Restart and pick how
                        you'd like to set up.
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

            <PathSummaryBlock state={state} archetypes={archetypes} />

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
                    {applying ? 'Applying…' : 'Apply and start filtering →'}
                </button>
            </div>
        </div>
    );
}

function ReviewHeader() {
    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">One last look</h1>
            <p className="mt-2 text-sm text-gray-600">
                Here's everything OpenAlter is about to apply. If anything's
                off, jump back and fix it. You can change all of this anytime
                in Filters.
            </p>
        </div>
    );
}

function PathSummaryBlock({
    state,
    archetypes,
}: {
    state: WizardState;
    archetypes: Archetype[];
}) {
    if (state.path === 'B') {
        const sourceLabelDisplay =
            state.importSourceLabel === 'chatgpt'
                ? 'ChatGPT'
                : state.importSourceLabel === 'claude'
                  ? 'Claude'
                  : 'another AI tool';
        return (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <h2 className="text-sm font-medium text-blue-900">
                    Imported from {sourceLabelDisplay}
                </h2>
                <p className="mt-1 text-xs text-blue-800">
                    You can re-import or switch to manual setup if anything
                    looks wrong.
                </p>
            </div>
        );
    }
    if (state.path === 'C') {
        const selected = archetypes.filter((a) =>
            state.selectedCategoryIds.includes(a.id),
        );
        return (
            <div className="bg-white rounded-lg border border-gray-200 p-4">
                <h2 className="text-sm font-medium text-gray-900">
                    Categories you picked ({selected.length})
                </h2>
                <ul className="mt-2 flex flex-wrap gap-2">
                    {selected.map((c) => (
                        <li
                            key={c.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-gray-100 rounded text-xs"
                        >
                            <span>{c.icon}</span>
                            <span>{c.display_name}</span>
                        </li>
                    ))}
                </ul>
            </div>
        );
    }
    // Path A
    return (
        <div className="bg-white rounded-lg border border-gray-200 p-4">
            <h2 className="text-sm font-medium text-gray-900">
                Skip-setup baseline
            </h2>
            <p className="mt-1 text-xs text-gray-600">
                You started with the minimal anti-spam baseline. OpenAlter will
                learn your preferences from your thumbs-up / thumbs-down
                feedback over the first few days.
            </p>
        </div>
    );
}

function ImpactStrip({ state }: { state: WizardState }) {
    const cells: Array<{ count: number; label: string }> = [
        { count: state.topics.length, label: 'topics' },
        { count: state.blockedPatterns.length, label: 'blocked phrases' },
        { count: state.antiPreferences.length, label: 'things to avoid' },
        { count: state.preferredSources.length, label: 'sources' },
    ];
    return (
        <div className="bg-indigo-50 rounded-xl border border-indigo-100 p-4 grid grid-cols-2 md:grid-cols-4 gap-4">
            {cells.map((c) => (
                <div key={c.label}>
                    <div className="text-2xl font-semibold text-gray-900 leading-none">
                        {c.count}
                    </div>
                    <div className="mt-1 text-sm text-gray-700">{c.label}</div>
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
                        <span>About</span>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                            {desc.length}/500
                        </span>
                    </div>
                    {desc ? (
                        <pre className="font-mono text-sm bg-gray-50 p-3 rounded whitespace-pre-wrap break-words text-gray-800">
                            {desc}
                        </pre>
                    ) : (
                        <BenignEmpty>Empty — OpenAlter will use defaults.</BenignEmpty>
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
                <BenignEmpty>
                    No topics — OpenAlter will learn what you care about from
                    your thumbs-up / thumbs-down feedback over the first few
                    days.
                </BenignEmpty>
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
                    <div className="text-xs text-gray-500 mb-1.5">Blocked phrases</div>
                    {state.blockedPatterns.length === 0 ? (
                        <BenignEmpty>
                            No exact-match blocks — every post is judged on
                            content.
                        </BenignEmpty>
                    ) : (
                        <ChipList values={state.blockedPatterns} />
                    )}
                </div>
                <div>
                    <div className="text-xs text-gray-500 mb-1.5">Things to avoid</div>
                    {state.antiPreferences.length === 0 ? (
                        <BenignEmpty>
                            No anti-preferences set — broad topics pass through.
                        </BenignEmpty>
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
