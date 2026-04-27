// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13: Core → Scraper command schemas.
 *
 * These are sent via child.stdin.write(JSON.stringify(cmd) + '\n').
 * They are NOT part of IpcScraperMessage (that union is Scraper→Core only).
 * These schemas exist for type safety when Core builds commands to send.
 */
import { z } from 'zod';

export const IpcScrapeCommentsCommand = z.object({
    cmd: z.literal('scrape_comments'),
    platform: z.literal('twitter'),
    post_ids: z.array(z.string()).min(1).max(10),
    max_per_post: z.number().int().min(1).max(50).default(20),
});
export type IpcScrapeCommentsCommand = z.infer<typeof IpcScrapeCommentsCommand>;

export const IpcPostCommentCommand = z.object({
    cmd: z.literal('post_comment'),
    platform: z.literal('twitter'),
    post_id: z.string(),
    reply_to_comment_id: z.string().optional(),
    text: z.string().min(1).max(280),
    outbound_id: z.number().int(),
    /**
     * SHA-256 hash of the exact text being sent (W3 integrity check).
     * Computed by QueueManager before IPC send.
     */
    text_hash: z.string().length(64),
});
export type IpcPostCommentCommand = z.infer<typeof IpcPostCommentCommand>;
