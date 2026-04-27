// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { Loader2 } from 'lucide-react';

export default function LoadingState({ message = 'Loading...' }: { message?: string }) {
    return (
        <div className="flex items-center justify-center py-16">
            <Loader2 className="w-6 h-6 animate-spin text-gray-400 mr-3" />
            <span className="text-gray-500">{message}</span>
        </div>
    );
}
