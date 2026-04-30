// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Step 1 — Path picker.
 *
 * Three options:
 *   - Path B (Import from ChatGPT/Claude) — equal-weight card, left
 *   - Path C (Pick categories)            — equal-weight card, right
 *   - Path A (Skip setup)                 — small text link below
 *
 * Copy verbatim from docs/wizard-copy.md § Step 1. Parent owns flow —
 * onSelect dispatches the SELECT_PATH action; this component does no
 * navigation.
 */

import type { Path } from './state';

export interface PathPickerProps {
    onSelect: (path: Path) => void;
}

export function PathPicker({ onSelect }: PathPickerProps) {
    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">
                Set up OpenAlter
            </h1>
            <p className="mt-2 text-sm text-gray-600">
                OpenAlter filters your X feed against what you actually care
                about. Pick how you want to start.
            </p>

            <div className="mt-8 grid gap-4 sm:grid-cols-2">
                <button
                    type="button"
                    onClick={() => onSelect('B')}
                    className="text-left p-5 border border-gray-200 rounded-lg bg-white hover:border-blue-400 hover:bg-blue-50 transition focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                    <div className="text-base font-semibold text-gray-900">
                        Import from ChatGPT or Claude
                    </div>
                    <div className="mt-2 text-sm text-gray-600">
                        Already use ChatGPT or Claude regularly? Pull what they
                        know about your interests over to OpenAlter. Paste a
                        prompt, paste the answer back, done.
                    </div>
                    <div className="mt-4 flex items-center justify-between">
                        <span className="text-sm font-medium text-blue-600">
                            Import profile →
                        </span>
                        <span className="text-xs text-gray-500">~3 minutes</span>
                    </div>
                </button>

                <button
                    type="button"
                    onClick={() => onSelect('C')}
                    className="text-left p-5 border border-gray-200 rounded-lg bg-white hover:border-blue-400 hover:bg-blue-50 transition focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                    <div className="text-base font-semibold text-gray-900">
                        Pick what you care about
                    </div>
                    <div className="mt-2 text-sm text-gray-600">
                        Choose from a few broad categories — Science,
                        Technology, History, Health & Medicine, Quality News,
                        Business. Mix and match. We'll seed your filter from
                        there.
                    </div>
                    <div className="mt-4 flex items-center justify-between">
                        <span className="text-sm font-medium text-blue-600">
                            Pick categories →
                        </span>
                        <span className="text-xs text-gray-500">~5 minutes</span>
                    </div>
                </button>
            </div>

            <div className="mt-6 text-center">
                <button
                    type="button"
                    onClick={() => onSelect('A')}
                    className="text-sm text-gray-600 underline hover:text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded"
                >
                    Skip setup, I'll fine-tune later →
                </button>
                <p className="mt-2 text-xs text-gray-500">
                    You'll start with a minimal anti-spam baseline. Add topics,
                    sources, and filters anytime in the Filters page.
                </p>
            </div>
        </div>
    );
}
