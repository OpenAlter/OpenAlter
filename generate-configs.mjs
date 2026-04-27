// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from 'fs';
import { stringify } from 'yaml';
import { DEFAULT_OPERATOR_CONFIG, DEFAULT_FILTERS_CONFIG, DEFAULT_PLATFORMS_CONFIG } from './dist/config/defaults.js';

await fs.mkdir('./config', { recursive: true });
await fs.writeFile('./config/operator.yaml', stringify(DEFAULT_OPERATOR_CONFIG));
await fs.writeFile('./config/filters.yaml', stringify(DEFAULT_FILTERS_CONFIG));
await fs.writeFile('./config/platforms.yaml', stringify(DEFAULT_PLATFORMS_CONFIG));
console.log('Configs generated successfully');
