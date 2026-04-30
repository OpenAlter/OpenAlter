// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path C category picker — multi-select cards. Lives inside Step 1.
 *
 * Filters out the `blank` archetype (Path A target) and any imported-*
 * sentinel IDs (Path B labels) — they aren't selectable categories.
 *
 * Continue button stays disabled until at least one category is picked.
 * Parent owns flow: onContinue receives the selected ids and decides
 * what to do next (typically: aggregate, advance to Step 2).
 */

import { ChevronLeft, Check } from 'lucide-react';
import type { Archetype } from '../../api/client';

const HIDDEN_IDS = new Set([
    'blank',
    'imported-chatgpt',
    'imported-claude',
    'imported-other',
]);

export interface CategoryPickerProps {
    categories: Archetype[];
    selected: string[];
    onSelectionChange: (selected: string[]) => void;
    onContinue: () => void;
    onBack: () => void;
}

export function CategoryPicker({
    categories,
    selected,
    onSelectionChange,
    onContinue,
    onBack,
}: CategoryPickerProps) {
    const visible = categories.filter((a) => !HIDDEN_IDS.has(a.id));

    function toggle(id: string) {
        if (selected.includes(id)) {
            onSelectionChange(selected.filter((s) => s !== id));
        } else {
            onSelectionChange([...selected, id]);
        }
    }

    return (
        <div>
            <button
                type="button"
                onClick={onBack}
                className="flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900 mb-4"
            >
                <ChevronLeft className="w-4 h-4" /> Back
            </button>

            <h1 className="text-2xl font-semibold text-gray-900">
                What do you want OpenAlter to look for?
            </h1>
            <p className="mt-2 text-sm text-gray-600">
                Pick the broad categories that fit. You can pick as many as you
                like — we'll merge them. You'll be able to fine-tune individual
                topics on the next screen.
            </p>

            <div className="mt-6 grid gap-3 sm:grid-cols-2">
                {visible.map((cat) => {
                    const isSelected = selected.includes(cat.id);
                    return (
                        <button
                            key={cat.id}
                            type="button"
                            onClick={() => toggle(cat.id)}
                            className={`text-left p-4 border rounded-lg transition relative ${
                                isSelected
                                    ? 'border-blue-500 bg-blue-50'
                                    : 'border-gray-200 hover:border-gray-300 bg-white'
                            }`}
                        >
                            {isSelected && (
                                <span className="absolute top-3 right-3 inline-flex items-center justify-center w-5 h-5 rounded-full bg-blue-600 text-white">
                                    <Check className="w-3 h-3" />
                                </span>
                            )}
                            <div className="flex items-start gap-3">
                                <span className="text-2xl shrink-0">{cat.icon}</span>
                                <div className="flex-1">
                                    <div className="font-medium text-gray-900">
                                        {cat.display_name}
                                    </div>
                                    <div className="text-sm text-gray-600 mt-1">
                                        {cat.description}
                                    </div>
                                </div>
                            </div>
                        </button>
                    );
                })}
            </div>

            <p className="mt-4 text-xs text-gray-500">
                Pick at least one to continue. Mix as many as fit.
            </p>

            <div className="mt-6 flex justify-end">
                <button
                    type="button"
                    onClick={onContinue}
                    disabled={selected.length === 0}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white rounded text-sm font-medium"
                >
                    Continue →
                </button>
            </div>
        </div>
    );
}
