// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';

interface Props {
    value: string[];
    onChange: (next: string[]) => void;
    placeholder?: string;
    maxItemLength?: number;
    /** Optional transformer run on each token before it is added (e.g. lowercasing). */
    normalize?: (token: string) => string;
    id?: string;
}

/**
 * Chip-style input for string-array fields. Enter / comma commits a token,
 * Backspace on empty input removes the last chip. Duplicates are dropped
 * silently — the user gets the same set either way.
 */
export default function ChipInput({
    value,
    onChange,
    placeholder,
    maxItemLength,
    normalize,
    id,
}: Props) {
    const [draft, setDraft] = useState('');

    const commit = () => {
        let token = draft.trim();
        if (!token) return;
        if (normalize) token = normalize(token);
        if (maxItemLength && token.length > maxItemLength) {
            token = token.slice(0, maxItemLength);
        }
        if (!value.includes(token)) onChange([...value, token]);
        setDraft('');
    };

    const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            commit();
        } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
            e.preventDefault();
            onChange(value.slice(0, -1));
        }
    };

    return (
        <div className="flex flex-wrap gap-1.5 items-center border border-gray-300 rounded px-2 py-1.5 bg-white min-h-[38px]">
            {value.map((chip) => (
                <span
                    key={chip}
                    className="inline-flex items-center gap-1 bg-gray-100 text-gray-800 text-xs px-2 py-1 rounded"
                >
                    {chip}
                    <button
                        type="button"
                        onClick={() => onChange(value.filter((c) => c !== chip))}
                        className="text-gray-500 hover:text-gray-900"
                        aria-label={`Remove ${chip}`}
                    >
                        <X className="w-3 h-3" />
                    </button>
                </span>
            ))}
            <input
                id={id}
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKey}
                onBlur={commit}
                placeholder={value.length === 0 ? placeholder : ''}
                className="flex-1 min-w-[120px] text-sm outline-none bg-transparent"
            />
        </div>
    );
}
