// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import type { LucideIcon } from 'lucide-react';

interface StatusCardProps {
    title: string;
    ok: boolean;
    details: string[];
    icon: LucideIcon;
}

export default function StatusCard({ title, ok, details, icon: Icon }: StatusCardProps) {
    return (
        <div className={`bg-white rounded-lg border p-4 ${ok ? 'border-green-200' : 'border-red-200'}`}>
            <div className="flex items-center gap-3 mb-2">
                <div className={`p-2 rounded-lg ${ok ? 'bg-green-50' : 'bg-red-50'}`}>
                    <Icon className={`w-5 h-5 ${ok ? 'text-green-600' : 'text-red-500'}`} />
                </div>
                <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-gray-900 text-sm">{title}</h3>
                    <span className={`w-2 h-2 rounded-full ${ok ? 'bg-green-500' : 'bg-red-500'}`} />
                </div>
            </div>
            <div className="space-y-0.5 ml-12">
                {details.map((d, i) => (
                    <p key={i} className="text-xs text-gray-500">{d}</p>
                ))}
            </div>
        </div>
    );
}
