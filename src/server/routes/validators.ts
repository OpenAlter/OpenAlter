// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 4 — Request Validators
 * Zod schemas for feed, quarantine, and feedback query/body validation.
 * @module server/routes/validators
 */

import { z } from "zod";

export const FeedQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sort: z.enum(["relevance", "time"]).default("relevance"),
});

/**
 * Shell 15: mobile incremental sync. When `since` is present the server
 * returns up to 200 shown posts with shown_at_version > since, ordered
 * ascending. Page/limit are ignored in this mode — client loops on
 * hasMore/nextSince.
 */
export const FeedSinceQuerySchema = z.object({
    since: z.coerce.number().int().min(0),
});

export const QuarantineQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    per_page: z.coerce.number().int().min(1).max(100).default(20),
    tab: z.enum(["review", "technical", "all"]).default("review"),
    filter_level: z.enum(["L1", "L2", "L3"]).optional(),
    reason: z.string().optional(),
    rescued: z.enum(["true", "false"]).optional(),
    sort: z.enum(["newest", "oldest", "relevance_desc"]).default("newest"),
    date_from: z.string().optional(),
    date_to: z.string().optional(),
    // Legacy compat: limit maps to per_page
    limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const FeedbackBodySchema = z.object({
    action: z.enum(["approve", "reject"]),
    note: z.string().max(280).optional(),
});

export const AuditQuerySchema = z.object({
    actor: z.enum(["operator", "guardian", "system", "scraper"]).optional(),
    action: z.string().optional(),
    after: z.string().datetime().optional(),
    before: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(100),
    offset: z.coerce.number().int().min(0).default(0),
});

// Shell 6: Binary feedback for RAG learning (separate from Shell 3 FeedbackBodySchema)
export const OperatorFeedbackBodySchema = z.object({
    post_id: z.string().min(1),
    feedback: z.enum(['positive', 'negative']),
});

// Shell 6: Source priority management
export const SourcePriorityBodySchema = z.object({
    platform: z.string().min(1).max(100),
    source_type: z.enum(['account', 'list']),
    source_id: z.string().min(1).max(255),
    priority: z.enum(['high', 'medium', 'low', 'never_filter']),
    boost: z.number().min(0).max(1.0).default(0),
    name: z.string().max(255).nullable().optional(),
});

export const SourcePriorityQuerySchema = z.object({
    platform: z.string().optional(),
    source_type: z.enum(['account', 'list']).optional(),
});

export const ListMembersBodySchema = z.object({
    platform: z.string().min(1).max(100),
    list_id: z.string().min(1).max(255),
    members: z.array(z.string().min(1).max(255)).min(1),
});

export type FeedQuery = z.infer<typeof FeedQuerySchema>;
export type QuarantineQuery = z.infer<typeof QuarantineQuerySchema>;
export type FeedbackBody = z.infer<typeof FeedbackBodySchema>;
export type AuditQuery = z.infer<typeof AuditQuerySchema>;
export type OperatorFeedbackBody = z.infer<typeof OperatorFeedbackBodySchema>;
export type SourcePriorityBody = z.infer<typeof SourcePriorityBodySchema>;
export type SourcePriorityQuery = z.infer<typeof SourcePriorityQuerySchema>;
export type ListMembersBody = z.infer<typeof ListMembersBodySchema>;
