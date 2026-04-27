// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 4 — Source Priority Resolution
 *
 * Resolves source priority for a post based on its author handle
 * and platform. Checks source_priorities table for direct account
 * matches and list membership.
 *
 * Priority hierarchy:
 * 1. Direct account match (exact platform + handle)
 * 2. List membership (handle is member of a prioritized list)
 * 3. Default: 'medium' with boost 0.0
 *
 * @module pipeline/source_priority
 */

import type { DatabaseManager } from "../storage/database.js";

/** Resolved priority for a post's source */
export interface ResolvedPriority {
    priority: 'high' | 'medium' | 'low' | 'never_filter';
    boost: number;
    source: 'account' | 'list' | 'default';
    source_name: string | null;
}

/** Default priority when no source match found */
const DEFAULT_PRIORITY: ResolvedPriority = {
    priority: 'medium',
    boost: 0.0,
    source: 'default',
    source_name: null,
};

/**
 * Resolve source priority for a post author.
 *
 * 1. Check direct account match in source_priorities
 * 2. Check list membership → get list's priority
 * 3. Fall back to default (medium, boost 0.0)
 */
export function resolveSourcePriority(
    platform: string,
    authorHandle: string,
    db: DatabaseManager,
): ResolvedPriority {
    const raw = db.getRawDatabase();

    // 1. Direct account match
    const accountRow = raw.prepare(
        "SELECT priority, boost, name FROM source_priorities WHERE platform = ? AND source_type = 'account' AND source_id = ?"
    ).get(platform, authorHandle.toLowerCase()) as {
        priority: string;
        boost: number;
        name: string | null;
    } | undefined;

    if (accountRow) {
        return {
            priority: accountRow.priority as ResolvedPriority['priority'],
            boost: accountRow.boost,
            source: 'account',
            source_name: accountRow.name,
        };
    }

    // 2. List membership check
    const listRow = raw.prepare(`
        SELECT sp.priority, sp.boost, sp.name
        FROM list_members lm
        JOIN source_priorities sp ON sp.platform = lm.platform AND sp.source_type = 'list' AND sp.source_id = lm.list_id
        WHERE lm.platform = ? AND lm.member_handle = ?
        ORDER BY sp.boost DESC
        LIMIT 1
    `).get(platform, authorHandle.toLowerCase()) as {
        priority: string;
        boost: number;
        name: string | null;
    } | undefined;

    if (listRow) {
        return {
            priority: listRow.priority as ResolvedPriority['priority'],
            boost: listRow.boost,
            source: 'list',
            source_name: listRow.name,
        };
    }

    // 3. Default
    return { ...DEFAULT_PRIORITY };
}

/**
 * Apply source boost to L3 relevance score.
 * Additive boost, capped at 1.0.
 *
 * result = min(1.0, l3_relevance + boost)
 */
export function applySourceBoost(l3Relevance: number, boost: number): number {
    return Math.min(1.0, l3Relevance + boost);
}
