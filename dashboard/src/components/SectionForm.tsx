// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useMemo, useState } from 'react';
import { Save, Undo2, AlertTriangle, Loader2 } from 'lucide-react';
import type { AllowlistEntry } from '../api/client';
import type { SectionSaveResult } from '../hooks/useConfig';
import ChipInput from './ChipInput';

type FieldValue = string | boolean | string[];

interface Props {
    title: string;
    entries: AllowlistEntry[];
    values: Record<string, unknown>;
    onSave: (dirty: Record<string, unknown>) => Promise<SectionSaveResult>;
}

function coerceForInput(kind: AllowlistEntry['kind'], raw: unknown): FieldValue {
    if (kind === 'bool') return raw === true;
    if (kind === 'string[]' || kind === 'enum[]') {
        return Array.isArray(raw) ? (raw as string[]) : [];
    }
    if (raw == null) return '';
    return String(raw);
}

function parseForSave(kind: AllowlistEntry['kind'], raw: FieldValue): unknown {
    if (kind === 'bool') return raw === true;
    if (kind === 'string[]' || kind === 'enum[]') return Array.isArray(raw) ? raw : [];
    if (kind === 'int') return raw === '' ? null : Math.trunc(Number(raw));
    if (kind === 'float') return raw === '' ? null : Number(raw);
    return raw;
}

function equal(kind: AllowlistEntry['kind'], a: unknown, b: unknown): boolean {
    if (kind === 'bool') return Boolean(a) === Boolean(b);
    if (kind === 'string[]' || kind === 'enum[]') {
        const aa = Array.isArray(a) ? (a as string[]) : [];
        const bb = Array.isArray(b) ? (b as string[]) : [];
        if (aa.length !== bb.length) return false;
        for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return false;
        return true;
    }
    if (kind === 'int' || kind === 'float') {
        if (a == null && b == null) return true;
        return Number(a) === Number(b);
    }
    return (a ?? '') === (b ?? '');
}

export default function SectionForm({ title, entries, values, onSave }: Props) {
    const initial = useMemo(() => {
        const out: Record<string, FieldValue> = {};
        for (const e of entries) out[e.path] = coerceForInput(e.kind, values[e.path]);
        return out;
    }, [entries, values]);

    const [form, setForm] = useState<Record<string, FieldValue>>(initial);
    const [saving, setSaving] = useState(false);
    const [fieldError, setFieldError] = useState<{ path: string; message: string } | null>(null);

    useEffect(() => { setForm(initial); }, [initial]);

    const dirty: Record<string, unknown> = {};
    for (const e of entries) {
        const parsed = parseForSave(e.kind, form[e.path]);
        if (!equal(e.kind, parsed, values[e.path])) dirty[e.path] = parsed;
    }
    const dirtyCount = Object.keys(dirty).length;

    useEffect(() => {
        if (dirtyCount === 0) return;
        const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [dirtyCount]);

    const update = (path: string, v: FieldValue) => {
        setForm((prev) => ({ ...prev, [path]: v }));
        if (fieldError?.path === path) setFieldError(null);
    };

    const discard = () => {
        setForm(initial);
        setFieldError(null);
    };

    const save = async () => {
        if (dirtyCount === 0 || saving) return;
        setSaving(true);
        setFieldError(null);
        try {
            const result = await onSave(dirty);
            if (result.failed) {
                setFieldError({ path: result.failed.path, message: result.failed.error });
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="bg-white border border-gray-200 rounded-lg">
            <header className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                <h2 className="font-semibold text-gray-900">{title}</h2>
                {dirtyCount > 0 && (
                    <span className="text-xs px-2 py-0.5 bg-amber-100 text-amber-800 rounded-full">
                        {dirtyCount} unsaved {dirtyCount === 1 ? 'change' : 'changes'}
                    </span>
                )}
            </header>
            <div className="p-4 space-y-4">
                {entries.length === 0 ? (
                    <p className="text-sm text-gray-500">No editable fields in this section.</p>
                ) : (
                    entries.map((e) => {
                        const v = form[e.path];
                        const err = fieldError?.path === e.path ? fieldError.message : null;
                        const isDirty = e.path in dirty;
                        return (
                            <div key={e.path} className="flex items-start gap-4">
                                <div className="w-64 flex-shrink-0">
                                    <label htmlFor={e.path} className="text-sm font-medium text-gray-800 flex items-center gap-2">
                                        {e.label}
                                        {e.restartRequired && (
                                            <span
                                                title="Changing this requires a server restart"
                                                className="inline-flex items-center gap-0.5 text-[10px] uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5"
                                            >
                                                <AlertTriangle className="w-3 h-3" /> restart
                                            </span>
                                        )}
                                    </label>
                                    {e.description && (
                                        <div className="text-xs text-gray-600 mt-1 leading-snug">{e.description}</div>
                                    )}
                                    <div className="text-xs text-gray-500 mt-1 font-mono">{e.path}</div>
                                </div>
                                <div className="flex-1">
                                    <FieldInput entry={e} value={v} onChange={(nv) => update(e.path, nv)} />
                                    {e.unit && (
                                        <span className="text-xs text-gray-500 ml-2">{e.unit}</span>
                                    )}
                                    {isDirty && (
                                        <span className="text-xs text-amber-600 ml-2">changed</span>
                                    )}
                                    {err && (
                                        <div className="text-xs text-red-600 mt-1">{err}</div>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
            <footer className="px-4 py-3 border-t border-gray-200 flex items-center justify-end gap-2">
                <button
                    type="button"
                    onClick={discard}
                    disabled={dirtyCount === 0 || saving}
                    className="inline-flex items-center gap-2 px-3 py-1.5 border border-gray-300 text-gray-700 text-sm rounded hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                    <Undo2 className="w-4 h-4" /> Discard
                </button>
                <button
                    type="button"
                    onClick={() => { void save(); }}
                    disabled={dirtyCount === 0 || saving}
                    className="inline-flex items-center gap-2 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {saving ? 'Saving…' : 'Save'}
                </button>
            </footer>
        </section>
    );
}

function FieldInput({
    entry,
    value,
    onChange,
}: {
    entry: AllowlistEntry;
    value: FieldValue;
    onChange: (v: FieldValue) => void;
}) {
    if (entry.kind === 'bool') {
        return (
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                    id={entry.path}
                    type="checkbox"
                    checked={value === true}
                    onChange={(e) => onChange(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300"
                />
                <span className="text-sm text-gray-700">{value === true ? 'Enabled' : 'Disabled'}</span>
            </label>
        );
    }
    if (entry.kind === 'enum') {
        return (
            <select
                id={entry.path}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => onChange(e.target.value)}
                className="border border-gray-300 rounded px-2 py-1.5 text-sm min-w-[200px]"
            >
                {entry.enumValues?.map((v) => (
                    <option key={v} value={v}>{v}</option>
                ))}
            </select>
        );
    }
    if (entry.kind === 'string[]') {
        const arr = Array.isArray(value) ? value : [];
        // lowercase defaults to true (filter chip backcompat). Values fields opt out.
        const shouldLowercase = entry.lowercase !== false;
        return (
            <ChipInput
                id={entry.path}
                value={arr}
                onChange={onChange}
                placeholder={entry.placeholder ?? 'Type and press Enter'}
                maxItemLength={entry.maxItemLength}
                normalize={shouldLowercase ? (t) => t.toLowerCase() : undefined}
            />
        );
    }
    if (entry.kind === 'enum[]') {
        const arr = Array.isArray(value) ? value : [];
        const opts = entry.enumValues ?? [];
        return (
            <div className="flex flex-wrap gap-2">
                {opts.map((opt) => {
                    const checked = arr.includes(opt);
                    return (
                        <label
                            key={opt}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 border rounded text-sm cursor-pointer select-none ${
                                checked ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'
                            }`}
                        >
                            <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                    const next = e.target.checked
                                        ? [...arr, opt]
                                        : arr.filter((v) => v !== opt);
                                    onChange(next);
                                }}
                                className="hidden"
                            />
                            {opt}
                        </label>
                    );
                })}
            </div>
        );
    }
    if (entry.kind === 'int' || entry.kind === 'float') {
        return (
            <input
                id={entry.path}
                type="number"
                value={typeof value === 'string' ? value : ''}
                min={entry.min}
                max={entry.max}
                step={entry.kind === 'int' ? 1 : 'any'}
                onChange={(e) => onChange(e.target.value)}
                className="border border-gray-300 rounded px-2 py-1.5 text-sm w-40"
            />
        );
    }
    return (
        <input
            id={entry.path}
            type="text"
            value={typeof value === 'string' ? value : ''}
            maxLength={entry.max}
            placeholder={entry.placeholder}
            onChange={(e) => onChange(e.target.value)}
            className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full max-w-md"
        />
    );
}
