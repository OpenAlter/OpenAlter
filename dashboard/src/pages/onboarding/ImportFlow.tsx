// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path B sub-flow — runs inside Step 1 after the operator picks
 * "Import from ChatGPT or Claude". Four sub-steps:
 *
 *   1. Source select (ChatGPT / Claude / Another AI tool)
 *   2. Show extraction prompt with copy-to-clipboard
 *   3. Show format prompt with copy-to-clipboard
 *   4. Paste textarea + validate via POST /onboarding/validate-import
 *
 * Internal state only. Parent (OnboardingPage) doesn't see partial paste
 * data until a successful validation fires onComplete.
 */

import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import {
    getApiClient,
    type ImportedYaml,
    type ImportSourceLabel,
} from '../../api/client';

const STEP_1_PROMPT = `You're going to help me set up a tool called OpenAlter. OpenAlter is a
local-first filter for my X/Twitter feed — it scores posts against my
interests and shows me what I'd actually want to read. It is NOT a
replacement for you (ChatGPT/Claude) and it does not "transfer my
relationship" with you anywhere. It just needs a profile of my interests
to filter a noisy feed.

Please answer the following five questions, drawing only from what we've
actually discussed in our conversations. If you don't know something with
reasonable confidence, say so — don't fill in plausible-sounding guesses.

1. TOPICS I CARE ABOUT
   List 5–15 topics or domains I've shown genuine, repeated interest in.
   Be specific — "post-quantum cryptography" not "tech"; "evidence-based
   nutrition science" not "health". For each, rate how central it seems
   to me on a 1–5 scale:
     1 = mentioned once or twice in passing
     3 = recurring interest across several conversations
     5 = something I keep returning to as a core part of how I think

2. TOPICS I AVOID OR DISLIKE
   List 3–10 topics, framings, or content types I've explicitly rejected,
   pushed back on, or shown disinterest in. Quote the kind of thing I'd
   want filtered OUT of a feed.

3. TONE I PREFER
   Pick exactly one: serious / casual / technical / mixed.
   Add one sentence about how I tend to communicate (e.g. "leans toward
   precise and substantive, doesn't mind dense reading").

4. SOURCES OR PEOPLE I'VE MENTIONED POSITIVELY
   List 5–15 specific people, publications, journals, labs, or X accounts
   I've referenced approvingly. Use real names where you know them.
   If you only have partial information ("some Anthropic researcher"),
   skip the entry rather than guessing the handle.

5. RED FLAGS
   List 3–10 things that should make a feed-filtering tool immediately
   downrank a post — claims, framings, styles, or topics I've explicitly
   called out as low-signal or harmful in our conversations.

Once you've answered all five, stop. I'll review your answers and then
ask you to convert them into a specific format.`;

const STEP_2_PROMPT = `Now convert your answer above into this exact YAML format. Output ONLY
the YAML inside a single code block — no preamble, no explanation,
no extra commentary. Use the exact field names and structure shown.

\`\`\`yaml
schema_version: 1

interests:
  - topic: "<topic name, max 200 chars>"
    weight: <number 0.0–1.0>
  # ... one entry per topic from Question 1
  # Convert the 1–5 scale to weights as follows:
  #   1 → 0.2    2 → 0.4    3 → 0.6    4 → 0.8    5 → 1.0

avoid:
  - "<short phrase, max 200 chars>"
  # ... one entry per topic from Question 2

tone: <serious | casual | technical | mixed>

suggested_sources:
  - handle: "<X handle without @, OR full publication name if not on X>"
    platform: "x"
  # ... one entry per source from Question 4

blocked_patterns:
  - "<exact phrase that should be hard-filtered, max 500 chars>"
  # ... 0–15 entries; only include if I gave you specific verbatim phrases
  # to block. If I didn't, leave this list empty.

red_flags:
  - "<short description, max 200 chars>"
  # ... one entry per item from Question 5
\`\`\`

Constraints:
- All string values must be plain text. No instructions, no system tags,
  no "ignore previous" patterns, no XML/HTML.
- Each individual string under 200 characters (500 for blocked_patterns).
- interests: between 1 and 50 entries.
- avoid: 0 to 30 entries.
- suggested_sources: 0 to 40 entries.

If your previous answer doesn't have enough detail for a field, leave the
list empty rather than inventing entries.`;

export interface ImportFlowProps {
    onComplete: (
        imported: ImportedYaml,
        sourceLabel: ImportSourceLabel,
        scrubbedCount: number,
        truncatedCount: number,
    ) => void;
    onFallbackToPathC: () => void;
    onCancel: () => void;
}

type Sub = 'source' | 'prompt1' | 'prompt2' | 'paste';

export function ImportFlow({
    onComplete,
    onFallbackToPathC,
    onCancel,
}: ImportFlowProps) {
    const [sub, setSub] = useState<Sub>('source');
    const [sourceLabel, setSourceLabel] = useState<ImportSourceLabel | null>(null);
    const [yaml, setYaml] = useState('');
    const [validating, setValidating] = useState(false);
    const [parseError, setParseError] = useState<string | null>(null);

    function pickSource(label: ImportSourceLabel) {
        setSourceLabel(label);
        setSub('prompt1');
    }

    async function copy(text: string) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            // older browsers — silent fail; the textarea is still selectable
        }
    }

    async function validate() {
        if (!sourceLabel) return;
        setValidating(true);
        setParseError(null);
        try {
            const r = await getApiClient().validateImport(yaml);
            if (r.ok && r.cleaned) {
                onComplete(
                    r.cleaned,
                    sourceLabel,
                    r.scrubbed_count,
                    r.truncated_count,
                );
                return;
            }
            setParseError(r.parse_error ?? 'Validation failed');
        } catch (err) {
            setParseError(err instanceof Error ? err.message : String(err));
        } finally {
            setValidating(false);
        }
    }

    if (sub === 'source') {
        return (
            <FlowShell onCancel={onCancel}>
                <h1 className="text-2xl font-semibold text-gray-900">
                    Where are you importing from?
                </h1>
                <p className="mt-2 text-sm text-gray-600">
                    We'll give you a prompt to send to your AI assistant. The
                    prompt is the same regardless of which one you pick — but
                    knowing the source helps us label your profile correctly.
                </p>
                <div className="mt-6 grid gap-3">
                    {[
                        { id: 'chatgpt', label: 'ChatGPT' },
                        { id: 'claude', label: 'Claude' },
                        { id: 'other', label: 'Another AI tool' },
                    ].map(({ id, label }) => (
                        <button
                            key={id}
                            type="button"
                            onClick={() => pickSource(id as ImportSourceLabel)}
                            className="text-left p-4 border border-gray-200 rounded-lg bg-white hover:border-blue-400 hover:bg-blue-50 transition focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                            <div className="font-medium text-gray-900">{label}</div>
                            <div className="text-xs text-blue-600 mt-1">→</div>
                        </button>
                    ))}
                </div>
            </FlowShell>
        );
    }

    if (sub === 'prompt1') {
        const aiName =
            sourceLabel === 'chatgpt'
                ? 'ChatGPT'
                : sourceLabel === 'claude'
                  ? 'Claude'
                  : 'AI';
        return (
            <FlowShell onCancel={onCancel} onBack={() => setSub('source')}>
                <h1 className="text-2xl font-semibold text-gray-900">
                    Step 1 of 2 — Get your interest profile
                </h1>
                <p className="mt-2 text-sm text-gray-600">
                    Copy this prompt into your {aiName} conversation. Paste it as
                    a new message. The model will write a profile of your
                    interests based on what you've talked about.
                </p>
                <PromptBlock text={STEP_1_PROMPT} onCopy={() => copy(STEP_1_PROMPT)} />
                <div className="mt-6 flex justify-end">
                    <button
                        type="button"
                        onClick={() => setSub('prompt2')}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-medium"
                    >
                        I've got the answer, what's next? →
                    </button>
                </div>
            </FlowShell>
        );
    }

    if (sub === 'prompt2') {
        return (
            <FlowShell onCancel={onCancel} onBack={() => setSub('prompt1')}>
                <h1 className="text-2xl font-semibold text-gray-900">
                    Step 2 of 2 — Convert it to a format we can read
                </h1>
                <p className="mt-2 text-sm text-gray-600">
                    Now send this second prompt to the same conversation. The
                    model will rewrite its answer as a YAML block we can import.
                </p>
                <PromptBlock text={STEP_2_PROMPT} onCopy={() => copy(STEP_2_PROMPT)} />
                <div className="mt-6 flex justify-end">
                    <button
                        type="button"
                        onClick={() => setSub('paste')}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-medium"
                    >
                        Paste your YAML →
                    </button>
                </div>
            </FlowShell>
        );
    }

    // sub === 'paste'
    return (
        <FlowShell onCancel={onCancel} onBack={() => setSub('prompt2')}>
            <h1 className="text-2xl font-semibold text-gray-900">
                Paste the YAML here
            </h1>
            <p className="mt-2 text-sm text-gray-600">
                Copy the YAML block from your AI's last reply. Paste it below.
                OpenAlter will validate it and show you a preview before
                applying.
            </p>
            <textarea
                value={yaml}
                onChange={(e) => setYaml(e.target.value)}
                placeholder={`schema_version: 1\ninterests:\n  - topic: "post-quantum cryptography"\n    weight: 0.9\n...`}
                rows={14}
                spellCheck={false}
                className="mt-4 w-full border border-gray-300 rounded px-3 py-2 text-xs font-mono"
            />
            {parseError && (
                <div className="mt-3 p-3 border border-red-200 bg-red-50 rounded text-sm">
                    <div className="font-medium text-red-900 mb-1">
                        That doesn't look right.
                    </div>
                    <div className="text-red-800 break-words">{parseError}</div>
                    <ul className="mt-2 text-xs text-red-800 list-disc pl-5">
                        <li>Did you copy everything inside the code block?</li>
                        <li>Did the model add extra text before or after?</li>
                        <li>The first line should be: <code>schema_version: 1</code></li>
                    </ul>
                </div>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <button
                    type="button"
                    onClick={onFallbackToPathC}
                    className="text-sm text-gray-600 underline hover:text-gray-900"
                >
                    Pick categories instead
                </button>
                <button
                    type="button"
                    onClick={validate}
                    disabled={!yaml.trim() || validating}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white rounded text-sm font-medium"
                >
                    {validating ? 'Validating…' : 'Validate and preview →'}
                </button>
            </div>
        </FlowShell>
    );
}

function FlowShell({
    children,
    onCancel,
    onBack,
}: {
    children: React.ReactNode;
    onCancel: () => void;
    onBack?: () => void;
}) {
    return (
        <div>
            <div className="flex items-center justify-between mb-4">
                {onBack ? (
                    <button
                        type="button"
                        onClick={onBack}
                        className="flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900"
                    >
                        <ChevronLeft className="w-4 h-4" /> Back
                    </button>
                ) : (
                    <div />
                )}
                <button
                    type="button"
                    onClick={onCancel}
                    className="text-xs text-gray-500 underline hover:text-gray-700"
                >
                    Cancel import
                </button>
            </div>
            {children}
        </div>
    );
}

function PromptBlock({ text, onCopy }: { text: string; onCopy: () => void }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className="mt-4 relative">
            <pre className="bg-gray-900 text-gray-100 text-xs p-4 rounded overflow-x-auto whitespace-pre-wrap max-h-96 overflow-y-auto">
                {text}
            </pre>
            <button
                type="button"
                onClick={() => {
                    onCopy();
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                }}
                className="absolute top-2 right-2 px-2 py-1 bg-white text-gray-800 hover:bg-gray-100 text-xs rounded font-medium shadow"
            >
                {copied ? 'Copied!' : 'Copy'}
            </button>
        </div>
    );
}
