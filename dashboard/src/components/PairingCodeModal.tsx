// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { X } from 'lucide-react';
import type { PairingWindowOpenResponse, PairingWindowStatus } from '../api/client';

interface Props {
    open: PairingWindowOpenResponse;
    status: PairingWindowStatus | null;
    onCancel: () => void;
}

function secondsLeft(expiresAtIso: string): number {
    return Math.max(0, Math.ceil((new Date(expiresAtIso).getTime() - Date.now()) / 1000));
}

function formatMMSS(total: number): string {
    const m = Math.floor(total / 60).toString();
    const s = (total % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

export default function PairingCodeModal({ open, status, onCancel }: Props) {
    const [countdown, setCountdown] = useState(() => secondsLeft(open.expiresAt));

    useEffect(() => {
        const tick = () => setCountdown(secondsLeft(open.expiresAt));
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [open.expiresAt]);

    const payload = `openalter://pair?code=${encodeURIComponent(open.code)}`;

    return (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-gray-900 border border-gray-800 rounded-xl max-w-md w-full p-6 shadow-2xl">
                <div className="flex items-start justify-between mb-4">
                    <div>
                        <h2 className="text-lg font-semibold text-gray-100">Pair a new device</h2>
                        <p className="text-xs text-gray-400 mt-1">
                            Scan the QR with the OpenAlter iOS app, or enter the code manually.
                        </p>
                    </div>
                    <button
                        onClick={onCancel}
                        className="p-1 hover:bg-gray-800 rounded text-gray-400"
                        aria-label="Cancel"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="bg-white p-4 rounded-lg flex items-center justify-center mb-4">
                    <QRCodeSVG value={payload} size={192} level="M" includeMargin={false} />
                </div>

                <div className="text-center mb-4">
                    <div className="text-3xl font-mono font-bold tracking-widest text-gray-100 tabular-nums">
                        {open.code}
                    </div>
                    <div className="text-xs text-gray-500 mt-2">
                        Expires in <span className="font-mono">{formatMMSS(countdown)}</span>
                        {status?.active && status.attemptsRemaining < 5 && (
                            <> · {status.attemptsRemaining} attempt{status.attemptsRemaining === 1 ? '' : 's'} left</>
                        )}
                    </div>
                </div>

                <div className="text-xs text-gray-500 bg-gray-950 rounded p-3 mb-4 leading-relaxed">
                    No native app yet? Run this from any device on your Tailnet:
                    <pre className="mt-2 text-gray-300 overflow-x-auto">
{`curl -X POST http://<host>:3847/api/v1/pair \\
  -H 'Content-Type: application/json' \\
  -d '{"code":"${open.code}","device_name":"iPhone"}'`}
                    </pre>
                </div>

                <button
                    onClick={onCancel}
                    className="w-full px-4 py-2 border border-gray-700 text-gray-300 hover:bg-gray-800 rounded text-sm"
                >
                    Cancel pairing
                </button>
            </div>
        </div>
    );
}
