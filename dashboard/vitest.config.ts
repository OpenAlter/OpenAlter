// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        // Pure-function modules under src/lib/ — no DOM, no React.
        // Component tests would need jsdom + react-testing-library;
        // when added, switch this environment per-file via headers.
        environment: 'node',
        include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    },
});
