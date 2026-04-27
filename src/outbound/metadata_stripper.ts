// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 1 — Metadata Stripper (v0.4 stub)
 * @module outbound/metadata_stripper
 *
 * v0.4: Logs timing data for future analysis. No active randomization.
 * Extension point for future Behavioral Minimizer.
 */

import type { MetadataStripResult } from './types.js';

/**
 * Strip metadata from outbound context.
 * v0.4: Stub — logs timing information, no active data modification.
 *
 * @param context - Context with timestamp for timing logging
 * @returns MetadataStripResult with logged actions
 */
export function stripMetadata(context: { timestamp: string }): MetadataStripResult {
    const actions: string[] = [];

    // v0.4: Log timing (extension point for future behavioral minimizer)
    if (context.timestamp) {
        actions.push(`timing_logged:${context.timestamp}`);
    }

    return {
        actions,
        timing_logged: actions.length > 0,
    };
}
