// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15: feed_version helper.
 *
 * The single source of truth for bumping the feed counter is
 * DatabaseManager.markPostShownWithVersion, which wraps
 *   UPDATE feed_version SET counter = counter + 1 WHERE id = 1
 *   UPDATE filter_results SET final_status='shown', shown_at_version=? WHERE post_id=?
 * inside a BEGIN IMMEDIATE transaction.
 *
 * This module exposes a thin read accessor for route/handler code that should
 * NEVER bump the counter directly — the only legal bump path is the
 * state-transition write in the orchestrator. Keeping reads in one place makes
 * the dependency obvious when the counter semantics change.
 */

import type { DatabaseManager } from "../storage/database.js";

export function getFeedVersion(db: DatabaseManager): number {
    return db.getFeedVersion();
}
