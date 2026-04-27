// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";
import { NormalizedPostSchema } from "./normalized_post.js";

// --- Scraper → Core: data message ---
export const IpcDataMessage = z.object({
    type: z.literal("data"),
    post: NormalizedPostSchema,
});

// --- Scraper → Core: error message ---
export const IpcErrorMessage = z.object({
    type: z.literal("error"),
    code: z.string().min(1).max(100),
    message: z.string().max(10_000),
});

// --- Scraper → Core: heartbeat message ---
export const IpcHeartbeatMessage = z.object({
    type: z.literal("heartbeat"),
    ts: z.string().datetime(),
});

// --- Scraper → Core: done message ---
export const IpcDoneMessage = z.object({
    type: z.literal("done"),
    stats: z.object({
        postsScraped: z.number().int().nonnegative(),
        errorsEncountered: z.number().int().nonnegative(),
        durationMs: z.number().int().nonnegative(),
    }),
});

// --- Scraper → Core: credential expired message ---
export const IpcCredentialExpiredMessage = z.object({
    type: z.literal("credential_expired"),
    credential_id: z.string().min(1),
});

// --- Shell 13: Scraper → Core: comments_data ---
export const IpcCommentsDataMessage = z.object({
    type: z.literal("comments_data"),
    post_id: z.string(),
    comments: z.array(z.object({
        id: z.string(),
        author_handle: z.string(),
        author_display_name: z.string(),
        author_verified: z.boolean(),
        text: z.string(),
        likes: z.number(),
        created_at: z.string(),
        is_reply_to: z.string().nullable(),
        depth: z.number().int().min(0).max(2),
    })),
});

// --- Shell 13: Scraper → Core: write_result ---
export const IpcWriteResultMessage = z.object({
    type: z.literal("write_result"),
    outbound_id: z.number().int(),
    status: z.enum(["success", "failed"]),
    platform: z.literal("twitter"),
    comment_id: z.string().optional(),
    posted_at: z.string().optional(),
    error: z.string().optional(),
    retry_after_seconds: z.number().optional(),
});

// --- Discriminated union of all scraper messages ---
export const IpcScraperMessage = z.discriminatedUnion("type", [
    IpcDataMessage,
    IpcErrorMessage,
    IpcHeartbeatMessage,
    IpcDoneMessage,
    IpcCredentialExpiredMessage,
    IpcCommentsDataMessage,
    IpcWriteResultMessage,
]);

// --- Type exports ---
export type IpcDataMessage = z.infer<typeof IpcDataMessage>;
export type IpcErrorMessage = z.infer<typeof IpcErrorMessage>;
export type IpcHeartbeatMessage = z.infer<typeof IpcHeartbeatMessage>;
export type IpcDoneMessage = z.infer<typeof IpcDoneMessage>;
export type IpcCredentialExpiredMessage = z.infer<typeof IpcCredentialExpiredMessage>;
export type IpcCommentsDataMessage = z.infer<typeof IpcCommentsDataMessage>;
export type IpcWriteResultMessage = z.infer<typeof IpcWriteResultMessage>;
export type IpcScraperMessage = z.infer<typeof IpcScraperMessage>;
