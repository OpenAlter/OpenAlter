// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 2 — Comment Scraper + Persistence
 *
 * Two standalone functions:
 * - buildScrapeCommand: filter shown posts by relevance → IPC command (sync)
 * - persistComments: save comments_data batch to DB (sync)
 *
 * Design: These are pure functions; orchestrator and IPC callback each
 * call the appropriate one. No async plumbing through IPC layer needed.
 */

import type { DatabaseManager } from '../storage/database.js';
import type { IpcCommentsDataMessage } from '../schemas/ipc_messages.js';
import { IpcScrapeCommentsCommand } from './ipc_commands.js';

// ── Config ────────────────────────────────────────────────────

export interface CommentScrapeConfig {
    /** Minimum L3 relevance to trigger comment scraping */
    threshold: number;
    /** Max comments per post */
    maxPerPost: number;
    /** Max posts per batch (to avoid overloading scraper) */
    maxPostsPerBatch: number;
}

// ── buildScrapeCommand ────────────────────────────────────────

/**
 * Filter shown posts by relevance threshold and build an IPC command.
 *
 * Returns null if no posts meet threshold → caller skips IPC send.
 *
 * @param shownPosts — L3PostResult[] or similar with post.id and l3Output.relevance
 * @param config — engagement thresholds
 */
export function buildScrapeCommand(
    shownPosts: Array<{ post: { id: string }; l3Output: { relevance: number } | null }>,
    config: CommentScrapeConfig,
): IpcScrapeCommentsCommand | null {
    const eligible = shownPosts.filter(
        (p) => p.l3Output !== null && p.l3Output.relevance >= config.threshold,
    );

    const batch = eligible.slice(0, config.maxPostsPerBatch);

    if (batch.length === 0) return null;

    return IpcScrapeCommentsCommand.parse({
        cmd: 'scrape_comments',
        platform: 'twitter',
        post_ids: batch.map((p) => p.post.id),
        max_per_post: config.maxPerPost,
    });
}

// ── persistComments ───────────────────────────────────────────

/**
 * Persist a batch of comments received from scraper via onCommentsData.
 *
 * Uses INSERT OR IGNORE for dedup — duplicate comment IDs are silently skipped.
 * Returns count of newly persisted comments.
 */
export function persistComments(
    postId: string,
    comments: IpcCommentsDataMessage['comments'],
    db: DatabaseManager,
): number {
    let persisted = 0;

    for (const comment of comments) {
        try {
            db.insertComment({
                id: comment.id,
                post_id: postId,
                author_handle: comment.author_handle,
                author_display_name: comment.author_display_name,
                author_verified: comment.author_verified,
                text: comment.text,
                likes: comment.likes,
                created_at: comment.created_at,
                is_reply_to: comment.is_reply_to,
                depth: comment.depth,
            });
            persisted++;
        } catch {
            // INSERT OR IGNORE handles duplicates; any other error = skip
        }
    }

    return persisted;
}

// ── createCommentsDataHandler ─────────────────────────────────

/**
 * Factory: create an onCommentsData callback for IpcCallbacks.
 *
 * Usage (when wiring IpcManager.runSession() callbacks):
 * ```ts
 * import { createCommentsDataHandler } from './engagement/comment_scraper.js';
 *
 * const callbacks: IpcCallbacks = {
 *     ...otherCallbacks,
 *     onCommentsData: createCommentsDataHandler(db),
 * };
 * ```
 */
export function createCommentsDataHandler(
    db: DatabaseManager,
): (postId: string, comments: IpcCommentsDataMessage['comments']) => void {
    return (postId, comments) => {
        persistComments(postId, comments, db);
    };
}
