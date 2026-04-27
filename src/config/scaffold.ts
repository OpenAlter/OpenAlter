// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { stringify as yamlStringify } from "yaml";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "./defaults.js";

const SCAFFOLD = [
    {
        name: "operator.yaml",
        defaults: DEFAULT_OPERATOR_CONFIG,
        banner:
            "# OpenAlter operator config — auto-generated on first run.\n" +
            "# The in-app onboarding wizard will populate identity/values.\n" +
            "# See operator.yaml.example in the repo for a richly-commented reference.\n\n",
    },
    {
        name: "filters.yaml",
        defaults: DEFAULT_FILTERS_CONFIG,
        banner:
            "# OpenAlter filter rules — auto-generated on first run.\n" +
            "# The onboarding wizard will seed muted_keywords / filter_out / interests.\n\n",
    },
    {
        name: "platforms.yaml",
        defaults: DEFAULT_PLATFORMS_CONFIG,
        banner: "# OpenAlter platform overrides — auto-generated (empty).\n\n",
    },
] as const;

export async function ensureConfigScaffold(configDir: string): Promise<string[]> {
    await fs.mkdir(configDir, { recursive: true });
    const created: string[] = [];
    for (const { name, defaults, banner } of SCAFFOLD) {
        const target = path.join(configDir, name);
        if (existsSync(target)) continue;
        const body = banner + yamlStringify(defaults);
        await fs.writeFile(target, body, { encoding: "utf-8", flag: "wx" });
        created.push(name);
    }
    return created;
}
