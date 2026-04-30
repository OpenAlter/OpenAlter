// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // The `you-might-not-need-an-effect` guidance is correct in spirit but
      // assumes a fetch library (SWR / TanStack Query). Our hooks use the
      // canonical useCallback + useEffect data-fetching pattern, which is
      // safe under render batching. Re-enable if/when we adopt a fetch lib.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
])
