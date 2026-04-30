// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

interface RestartPendingContextValue {
    paths: string[];
    add(path: string): void;
    addMany(paths: string[]): void;
    clear(): void;
}

const Ctx = createContext<RestartPendingContextValue | null>(null);

export function RestartPendingProvider({ children }: { children: ReactNode }) {
    const [paths, setPaths] = useState<string[]>([]);

    const add = useCallback((p: string) => {
        setPaths((prev) => (prev.includes(p) ? prev : [...prev, p]));
    }, []);
    const addMany = useCallback((ps: string[]) => {
        if (ps.length === 0) return;
        setPaths((prev) => {
            const next = [...prev];
            for (const p of ps) if (!next.includes(p)) next.push(p);
            return next;
        });
    }, []);
    const clear = useCallback(() => setPaths([]), []);

    const value = useMemo(() => ({ paths, add, addMany, clear }), [paths, add, addMany, clear]);
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- co-locating provider + hook; HMR fast-refresh impact only
export function useRestartPending(): RestartPendingContextValue {
    const v = useContext(Ctx);
    if (!v) throw new Error('useRestartPending must be used inside <RestartPendingProvider>');
    return v;
}
