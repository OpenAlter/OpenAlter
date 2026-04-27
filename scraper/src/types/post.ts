// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — NormalizedPost, NormalizedComment, Cookie, WriteResult
 *
 * EXACT COPY of Core schemas (src/schemas/normalized_post.ts + ipc_messages.ts).
 * ANY deviation = Zod safeParse fail at Core boundary.
 *
 * Verified against Core:
 *   AuthorSchema: { handle, displayName } (camelCase)
 *   MetricsSchema: { likes?, reposts?, replies? }
 *   TimestampsSchema: { created, scraped } (ISO 8601 .datetime())
 *   raw_url: string
 */

import { z } from "zod";

// ── NormalizedPost ──

export const ScraperNormalizedPostSchema = z.object({
    id: z.string().min(1).max(512),
    platform: z.literal("twitter"),
    author: z.object({
        handle: z.string().min(1).max(255),
        displayName: z.string().max(255).default(""),
    }),
    content: z.object({
        text: z.string().min(1).max(100_000),
        lang: z.string().length(2).optional(),
    }),
    media: z.array(z.object({
        type: z.enum(["image", "video", "gif", "link"]),
        url: z.string().url().max(2048),
        poster_url: z.string().url().max(2048).optional(),
        local_path: z.string().max(512).optional(),
        local_poster_path: z.string().max(512).optional(),
    })).max(20).optional(),
    metrics: z.object({
        likes: z.number().int().nonnegative().optional(),
        reposts: z.number().int().nonnegative().optional(),
        replies: z.number().int().nonnegative().optional(),
    }).optional(),
    timestamps: z.object({
        created: z.string().datetime(),
        scraped: z.string().datetime(),
    }),
    raw_url: z.string().url().max(2048),
});

export type ScraperNormalizedPost = z.infer<typeof ScraperNormalizedPostSchema>;

// ── NormalizedComment ──
// Matches Core IpcCommentsDataMessage.comments items

export const NormalizedCommentSchema = z.object({
    id: z.string().min(1),
    author_handle: z.string().min(1),
    author_display_name: z.string(),
    author_verified: z.boolean(),
    text: z.string(),
    likes: z.number().int().nonnegative(),
    created_at: z.string(),
    is_reply_to: z.string().nullable(),
    depth: z.number().int().min(0).max(2),
});

export type NormalizedComment = z.infer<typeof NormalizedCommentSchema>;

// ── Cookie (Playwright-compatible) ──

export const CookieSchema = z.object({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    path: z.string(),
    expires: z.number().optional(),
    httpOnly: z.boolean().optional(),
    secure: z.boolean().optional(),
    sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
});

export type Cookie = z.infer<typeof CookieSchema>;

// ── WriteResult (v2, type defined now) ──

export const WriteResultSchema = z.object({
    success: z.boolean(),
    comment_id: z.string().optional(),
    posted_at: z.string().optional(),
    error: z.string().optional(),
    retry_after_seconds: z.number().optional(),
});

export type WriteResult = z.infer<typeof WriteResultSchema>;
