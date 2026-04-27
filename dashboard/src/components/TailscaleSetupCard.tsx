// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Check, Network, ExternalLink } from 'lucide-react';

type OS = 'macos' | 'linux' | 'windows';

interface Step {
    label: string;
    hint?: string;
    command?: string;
    link?: { href: string; text: string };
}

const STEPS: Record<OS, Step[]> = {
    macos: [
        {
            label: '1. Install Tailscale',
            hint: 'Homebrew (recommended):',
            command: 'brew install --cask tailscale',
        },
        {
            label: '2. Sign in',
            hint: 'Open the Tailscale menu-bar icon, sign in with GitHub / Google / email.',
        },
        {
            label: '3. Copy your tailnet IP',
            hint: 'Run this in a terminal and paste the output into the field below:',
            command: 'tailscale ip -4',
        },
    ],
    linux: [
        {
            label: '1. Install Tailscale',
            command: 'curl -fsSL https://tailscale.com/install.sh | sh',
        },
        {
            label: '2. Start and sign in',
            command: 'sudo tailscale up',
        },
        {
            label: '3. Copy your tailnet IP',
            hint: 'Run this and paste the output into the field below:',
            command: 'tailscale ip -4',
        },
    ],
    windows: [
        {
            label: '1. Install Tailscale',
            hint: 'Download the installer and run it:',
            link: { href: 'https://tailscale.com/download/windows', text: 'tailscale.com/download/windows' },
        },
        {
            label: '2. Sign in',
            hint: 'Open Tailscale from the system tray, sign in with GitHub / Google / email.',
        },
        {
            label: '3. Copy your tailnet IP',
            hint: 'From PowerShell or Command Prompt:',
            command: 'tailscale ip -4',
        },
    ],
};

function CopyButton({ text }: { text: string }) {
    const [copied, setCopied] = useState(false);
    async function onCopy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch { /* noop */ }
    }
    return (
        <button
            onClick={onCopy}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-gray-300 rounded bg-white text-gray-700 hover:bg-gray-50"
            title="Copy"
        >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
        </button>
    );
}

export default function TailscaleSetupCard({ defaultOpen }: { defaultOpen?: boolean }) {
    const [open, setOpen] = useState(defaultOpen ?? false);
    const [os, setOs] = useState<OS>('macos');

    const tabBase = 'px-3 py-1.5 text-sm rounded border transition-colors';
    const tabOn = 'bg-gray-900 text-white border-gray-900';
    const tabOff = 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50';

    return (
        <div className="bg-white border border-gray-200 rounded-lg">
            <button
                onClick={() => setOpen((v) => !v)}
                className="w-full flex items-center justify-between px-4 py-3 text-left"
            >
                <span className="flex items-center gap-2 font-semibold text-gray-900">
                    <Network className="w-5 h-5 text-gray-500" /> Tailscale setup
                </span>
                <span className="flex items-center gap-2 text-sm text-gray-500">
                    {open ? 'Hide' : 'Show'}
                    {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </span>
            </button>

            {open && (
                <div className="px-4 pb-4 border-t border-gray-100 pt-4 space-y-4">
                    <p className="text-sm text-gray-600">
                        Tailscale is a private WireGuard-based network — your server and your phone
                        get private <code className="bg-gray-100 px-1 rounded">100.x.y.z</code> addresses
                        and can reach each other from anywhere, with no public ports exposed.
                        {' '}
                        <a
                            href="https://tailscale.com/kb/1017/install"
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline inline-flex items-center gap-1"
                        >
                            tailscale.com/install <ExternalLink className="w-3 h-3" />
                        </a>
                    </p>

                    <div className="flex gap-2">
                        <button className={`${tabBase} ${os === 'macos' ? tabOn : tabOff}`} onClick={() => setOs('macos')}>macOS</button>
                        <button className={`${tabBase} ${os === 'linux' ? tabOn : tabOff}`} onClick={() => setOs('linux')}>Linux</button>
                        <button className={`${tabBase} ${os === 'windows' ? tabOn : tabOff}`} onClick={() => setOs('windows')}>Windows</button>
                    </div>

                    <ol className="space-y-3">
                        {STEPS[os].map((step, i) => (
                            <li key={i} className="text-sm">
                                <div className="font-medium text-gray-900">{step.label}</div>
                                {step.hint && <div className="text-gray-600 mt-0.5">{step.hint}</div>}
                                {step.command && (
                                    <div className="mt-1.5 flex items-center gap-2">
                                        <code className="flex-1 bg-gray-900 text-gray-100 px-3 py-1.5 rounded text-xs font-mono overflow-x-auto">
                                            {step.command}
                                        </code>
                                        <CopyButton text={step.command} />
                                    </div>
                                )}
                                {step.link && (
                                    <a
                                        href={step.link.href}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="mt-1 inline-flex items-center gap-1 text-blue-600 hover:underline text-sm"
                                    >
                                        {step.link.text} <ExternalLink className="w-3.5 h-3.5" />
                                    </a>
                                )}
                            </li>
                        ))}
                    </ol>

                    <div className="text-xs text-gray-500 border-t border-gray-100 pt-3">
                        Your phone needs Tailscale too —{' '}
                        <a
                            href="https://apps.apple.com/app/tailscale/id1470499037"
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline"
                        >
                            App Store
                        </a>
                        {' · '}
                        <a
                            href="https://play.google.com/store/apps/details?id=com.tailscale.ipn"
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-600 hover:underline"
                        >
                            Play Store
                        </a>
                        {' — '}
                        sign in with the same account.
                    </div>
                </div>
            )}
        </div>
    );
}
