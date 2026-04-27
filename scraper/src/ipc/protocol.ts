// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — IPC Protocol (Zod schemas)
 *
 * Core → Scraper (stdin commands)
 * Scraper → Core (stdout messages)
 *
 * ⚠️ REVIEW FIX #1: Scraper→Core messages MUST match Core's IpcScraperMessage
 * discriminated union (src/schemas/ipc_messages.ts).
 * Core does NOT expect request_id on data/error/heartbeat/done.
 */

import { z } from "zod";
import {
    ScraperNormalizedPostSchema,
    NormalizedCommentSchema,
    CookieSchema,
} from "../types/post.js";
import {
    ScrapeTargetSchema,
    ScrollConfigSchema,
    BrowserFingerprintSchema,
} from "../types/config.js";

// ════════════════════════════════════════════
// Core → Scraper (stdin commands)
// ════════════════════════════════════════════

export const InjectCredentialsCmd = z.object({
    cmd: z.literal("inject_credentials"),
    request_id: z.string().uuid(),
    platform: z.literal("twitter"),
    cookies: z.array(CookieSchema),
    fingerprint: BrowserFingerprintSchema,
});

export const ScrapeFeedCmd = z.object({
    cmd: z.literal("scrape_feed"),
    request_id: z.string().uuid(),
    platform: z.literal("twitter"),
    targets: z.array(ScrapeTargetSchema).min(1),
    max_posts: z.number().int().positive().default(200),
    scroll_config: ScrollConfigSchema.optional(),
});

export const ScrapeCommentsCmd = z.object({
    cmd: z.literal("scrape_comments"),
    request_id: z.string().uuid(),
    platform: z.literal("twitter"),
    post_ids: z.array(z.string()).min(1).max(20),
    max_per_post: z.number().int().positive().default(20),
});

export const StopCmd = z.object({
    cmd: z.literal("stop"),
    request_id: z.string().uuid(),
});

export const CoreCommand = z.discriminatedUnion("cmd", [
    InjectCredentialsCmd,
    ScrapeFeedCmd,
    ScrapeCommentsCmd,
    StopCmd,
]);

export type CoreCommand = z.infer<typeof CoreCommand>;

// ════════════════════════════════════════════
// Scraper → Core (stdout messages)
// ════════════════════════════════════════════
// These MUST match Core's IpcScraperMessage discriminated union.
// Core does NOT expect request_id on data/error/heartbeat.

// Matches Core IpcDataMessage: { type: "data", post: NormalizedPostSchema }
export const DataMsg = z.object({
    type: z.literal("data"),
    post: ScraperNormalizedPostSchema,
});

// Matches Core IpcErrorMessage: { type: "error", code, message }
export const ErrorMsg = z.object({
    type: z.literal("error"),
    code: z.string().min(1).max(100),
    message: z.string().max(10_000),
});

// Matches Core IpcHeartbeatMessage: { type: "heartbeat", ts }
export const HealthMsg = z.object({
    type: z.literal("heartbeat"),
    ts: z.string().datetime(),
});

// Matches Core IpcDoneMessage
export const DoneMsg = z.object({
    type: z.literal("done"),
    stats: z.object({
        postsScraped: z.number().int().nonnegative(),
        errorsEncountered: z.number().int().nonnegative(),
        durationMs: z.number().int().nonnegative(),
    }),
});

// Matches Core IpcCredentialExpiredMessage
export const CredentialExpiredMsg = z.object({
    type: z.literal("credential_expired"),
    credential_id: z.string().min(1),
});

// Matches Core IpcCommentsDataMessage (Shell 13)
export const CommentsMsg = z.object({
    type: z.literal("comments_data"),
    post_id: z.string(),
    comments: z.array(NormalizedCommentSchema),
});

// Matches Core IpcWriteResultMessage (Shell 13, v2)
export const WriteResultMsg = z.object({
    type: z.literal("write_result"),
    outbound_id: z.number().int(),
    status: z.enum(["success", "failed"]),
    platform: z.literal("twitter"),
    comment_id: z.string().optional(),
    posted_at: z.string().optional(),
    error: z.string().optional(),
    retry_after_seconds: z.number().optional(),
});

// ── Internal-only messages (used within scraper, not in Core IpcScraperMessage) ──

export const CookiesMsg = z.object({
    type: z.literal("cookies"),
    platform: z.literal("twitter"),
    cookies: z.array(CookieSchema),
    handle: z.string().optional(),
});

export const ReadyMsg = z.object({
    type: z.literal("ready"),
    platform: z.string(),
});

// ── Discriminated union sent on stdout ──
// Scraper emits ALL of these. Core's IpcScraperMessage validates the subset it knows.
// Unknown types (ReadyMsg, CookiesMsg) are dropped by Core as linesDropped (safe).
export const ScraperMessage = z.discriminatedUnion("type", [
    DataMsg,
    ErrorMsg,
    HealthMsg,
    DoneMsg,
    CredentialExpiredMsg,
    CommentsMsg,
    WriteResultMsg,
    CookiesMsg,
    ReadyMsg,
]);

export type ScraperMessage = z.infer<typeof ScraperMessage>;

// Re-export individual types
export type DataMsg = z.infer<typeof DataMsg>;
export type ErrorMsg = z.infer<typeof ErrorMsg>;
export type HealthMsg = z.infer<typeof HealthMsg>;
export type DoneMsg = z.infer<typeof DoneMsg>;
export type CredentialExpiredMsg = z.infer<typeof CredentialExpiredMsg>;
export type CommentsMsg = z.infer<typeof CommentsMsg>;
export type WriteResultMsg = z.infer<typeof WriteResultMsg>;
export type CookiesMsg = z.infer<typeof CookiesMsg>;
export type ReadyMsg = z.infer<typeof ReadyMsg>;
