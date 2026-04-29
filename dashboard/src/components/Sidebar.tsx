// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { NavLink } from 'react-router-dom';
import { Newspaper, ShieldAlert, Activity, FileText, Users, MessageSquare, Smartphone, Settings, Filter } from 'lucide-react';
import { useQuarantineBadge } from '../hooks/useQuarantine';
import { useOutboundBadge } from '../hooks/useOutbound';

const navItems = [
    { to: '/feed', label: 'Feed', icon: Newspaper },
    { to: '/quarantine', label: 'Quarantine', icon: ShieldAlert, badge: 'quarantine' as const },
    { to: '/outbound', label: 'Outbound', icon: MessageSquare, badge: 'outbound' as const },
    { to: '/sources', label: 'Sources', icon: Users },
    { to: '/mobile', label: 'Mobile', icon: Smartphone },
    { to: '/system', label: 'System', icon: Activity },
    { to: '/filters', label: 'Filters', icon: Filter },
    { to: '/settings', label: 'Settings', icon: Settings },
    { to: '/audit', label: 'Audit', icon: FileText },
];

export default function Sidebar() {
    const { count: quarantineBadgeCount } = useQuarantineBadge();
    const { count: outboundBadgeCount } = useOutboundBadge();

    return (
        <aside className="fixed left-0 top-0 bottom-0 w-60 bg-gray-900 text-gray-100 flex flex-col">
            {/* Header */}
            <div className="px-5 py-5 border-b border-gray-800">
                <h1 className="text-lg font-bold tracking-tight">OpenAlter</h1>
                <p className="text-xs text-gray-500 mt-0.5">Dashboard</p>
            </div>

            {/* Nav */}
            <nav className="flex-1 py-4 px-3 space-y-1">
                {navItems.map(({ to, label, icon: Icon, badge }) => (
                    <NavLink
                        key={to}
                        to={to}
                        className={({ isActive }) =>
                            `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ${isActive
                                ? 'bg-gray-800 text-white'
                                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/50'
                            }`
                        }
                    >
                        <Icon className="w-5 h-5 flex-shrink-0" />
                        {label}
                        {badge === 'quarantine' && quarantineBadgeCount > 0 && (
                            <span className="ml-auto bg-red-500 text-white text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
                                {quarantineBadgeCount > 99 ? '99+' : quarantineBadgeCount}
                            </span>
                        )}
                        {badge === 'outbound' && outboundBadgeCount > 0 && (
                            <span className="ml-auto bg-blue-500 text-white text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
                                {outboundBadgeCount > 99 ? '99+' : outboundBadgeCount}
                            </span>
                        )}
                    </NavLink>
                ))}
            </nav>

            {/* Footer */}
            <div className="px-5 py-4 border-t border-gray-800">
                <p className="text-xs text-gray-600">OpenAlter v0.4.1</p>
            </div>
        </aside>
    );
}
