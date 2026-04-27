// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { useMemo, useState } from 'react';
import { Smartphone, RotateCcw, Trash2, Plus, ShieldCheck } from 'lucide-react';
import { useConfig } from '../hooks/useConfig';
import { useMobileDevices } from '../hooks/useMobileDevices';
import { usePairingWindow } from '../hooks/usePairingWindow';
import { useRestartPending } from '../components/RestartPendingContext';
import PairingCodeModal from '../components/PairingCodeModal';
import SectionForm from '../components/SectionForm';
import TailscaleSetupCard from '../components/TailscaleSetupCard';
import ReachabilityCard from '../components/ReachabilityCard';
import LoadingState from '../components/LoadingState';
import ErrorMessage from '../components/ErrorMessage';
import type { MobileDevice } from '../api/client';

function formatDate(iso: string | null): string {
    if (!iso) return '—';
    try {
        const d = new Date(iso);
        return d.toLocaleString();
    } catch {
        return iso;
    }
}

function deviceStatus(d: MobileDevice): { label: string; color: string } {
    if (d.revoked_at) return { label: 'revoked', color: 'text-gray-500' };
    if (d.rotation_pending) return { label: 'rotating', color: 'text-amber-600' };
    if (d.expires_at && new Date(d.expires_at).getTime() < Date.now()) {
        return { label: 'expired', color: 'text-red-600' };
    }
    return { label: 'active', color: 'text-emerald-600' };
}

export default function MobileBridgePage() {
    const { state, loading, error, saveSection, refetch: refetchConfig } = useConfig();
    const mobileEnabled = state?.values['mobile.enabled'] === true;
    const {
        devices,
        loading: devicesLoading,
        error: devicesError,
        refetch: refetchDevices,
        revoke,
    } = useMobileDevices(mobileEnabled);
    const { addMany } = useRestartPending();
    const pairing = usePairingWindow({ onComplete: () => { void refetchDevices(); } });
    const [deviceName, setDeviceName] = useState('');
    const [pairError, setPairError] = useState<string | null>(null);

    const mobileEntries = useMemo(
        () => state?.entries.filter((e) => e.section === 'mobile') ?? [],
        [state],
    );
    const mobileValues = useMemo(() => {
        if (!state) return {};
        const out: Record<string, unknown> = {};
        for (const e of mobileEntries) out[e.path] = state.values[e.path];
        return out;
    }, [state, mobileEntries]);

    if (loading) return <LoadingState message="Loading mobile bridge config…" />;
    if (error || !state) return <ErrorMessage message={error ?? 'Failed to load'} onRetry={refetchConfig} />;

    async function openPairing() {
        if (!deviceName.trim()) { setPairError('Device name is required'); return; }
        setPairError(null);
        try {
            await pairing.openNew(deviceName.trim());
            setDeviceName('');
        } catch (err) {
            setPairError(err instanceof Error ? err.message : 'Failed to open pairing window');
        }
    }

    return (
        <div className="max-w-5xl mx-auto py-6 px-4 space-y-6">
            <div className="flex items-start gap-3">
                <Smartphone className="w-6 h-6 text-gray-700" />
                <div>
                    <h1 className="text-2xl font-semibold text-gray-900">Mobile bridge</h1>
                    <p className="text-sm text-gray-500 mt-1">
                        Private API over Tailscale for your phone. Pair devices here.
                    </p>
                </div>
            </div>

            {/* Tailscale setup — open by default when IP is missing */}
            <TailscaleSetupCard
                defaultOpen={!state.values['mobile.tailscale_interface_ip']}
            />

            {/* Configuration section */}
            <SectionForm
                title="Configuration"
                entries={mobileEntries}
                values={mobileValues}
                onSave={async (dirty) => {
                    // Schema requires tailscale_interface_ip set before enabled=true.
                    // Reorder: enabled=true goes last, enabled=false goes first.
                    const ordered: Record<string, unknown> = {};
                    const keys = Object.keys(dirty).sort((a, b) => {
                        if (a === 'mobile.enabled') return dirty[a] === true ? 1 : -1;
                        if (b === 'mobile.enabled') return dirty[b] === true ? -1 : 1;
                        return 0;
                    });
                    for (const k of keys) ordered[k] = dirty[k];
                    const res = await saveSection(ordered);
                    addMany(res.restartRequiredPaths);
                    return res;
                }}
            />

            {/* Reachability */}
            <ReachabilityCard mobileEnabled={mobileEnabled} />

            {/* Pairing + devices */}
            {mobileEnabled ? (
                <div className="bg-white border border-gray-200 rounded-lg">
                    <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                        <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                            <ShieldCheck className="w-5 h-5 text-gray-500" /> Paired devices
                        </h2>
                        <div className="flex items-center gap-2">
                            <input
                                type="text"
                                value={deviceName}
                                onChange={(e) => setDeviceName(e.target.value)}
                                placeholder="Device name (e.g. My iPhone)"
                                className="border border-gray-300 rounded px-2 py-1.5 text-sm"
                            />
                            <button
                                onClick={() => { void openPairing(); }}
                                disabled={pairing.open != null}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-gray-900 text-white text-sm rounded hover:bg-gray-800 disabled:opacity-40"
                            >
                                <Plus className="w-4 h-4" /> Pair new device
                            </button>
                        </div>
                    </div>
                    {pairError && (
                        <div className="px-4 py-2 text-sm text-red-600 border-b border-red-100 bg-red-50">
                            {pairError}
                        </div>
                    )}
                    {devicesLoading ? (
                        <div className="p-6 text-sm text-gray-500">Loading devices…</div>
                    ) : devicesError ? (
                        <div className="p-6 text-sm text-red-600">{devicesError}</div>
                    ) : !devices || devices.length === 0 ? (
                        <div className="p-10 text-center text-gray-500 text-sm">
                            No devices paired yet.
                        </div>
                    ) : (
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50 text-gray-600 text-xs uppercase tracking-wide">
                                <tr>
                                    <th className="px-4 py-2 text-left font-medium">Name</th>
                                    <th className="px-4 py-2 text-left font-medium">Status</th>
                                    <th className="px-4 py-2 text-left font-medium">Token</th>
                                    <th className="px-4 py-2 text-left font-medium">Last used</th>
                                    <th className="px-4 py-2 text-left font-medium">Expires</th>
                                    <th className="px-4 py-2"></th>
                                </tr>
                            </thead>
                            <tbody>
                                {devices.map((d) => {
                                    const st = deviceStatus(d);
                                    return (
                                        <tr key={d.id} className="border-t border-gray-100">
                                            <td className="px-4 py-2 font-medium text-gray-900">{d.device_name}</td>
                                            <td className={`px-4 py-2 ${st.color}`}>{st.label}</td>
                                            <td className="px-4 py-2 font-mono text-xs text-gray-600">{d.token_prefix}…</td>
                                            <td className="px-4 py-2 text-gray-600">{formatDate(d.last_used_at)}</td>
                                            <td className="px-4 py-2 text-gray-600">{formatDate(d.expires_at)}</td>
                                            <td className="px-4 py-2 text-right">
                                                {!d.revoked_at && (
                                                    <button
                                                        onClick={async () => {
                                                            if (!confirm(`Revoke "${d.device_name}"? This is immediate.`)) return;
                                                            await revoke(d.id);
                                                        }}
                                                        className="inline-flex items-center gap-1 text-red-600 hover:text-red-700 text-xs"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" /> Revoke
                                                    </button>
                                                )}
                                                {d.rotation_pending && (
                                                    <span className="inline-flex items-center gap-1 text-amber-600 text-xs ml-2">
                                                        <RotateCcw className="w-3.5 h-3.5" /> rotation pending
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}
                </div>
            ) : (
                <div className="bg-gray-50 border border-gray-200 rounded-lg p-10 text-center">
                    <Smartphone className="w-8 h-8 text-gray-400 mx-auto mb-2" />
                    <p className="text-gray-700 font-medium">Mobile bridge is disabled.</p>
                    <p className="text-sm text-gray-500 mt-1">
                        Enable it above, set your Tailscale IP, save, then restart the server.
                    </p>
                </div>
            )}

            {pairing.open && (
                <PairingCodeModal
                    open={pairing.open}
                    status={pairing.status}
                    onCancel={() => { void pairing.cancel(); }}
                />
            )}
        </div>
    );
}
