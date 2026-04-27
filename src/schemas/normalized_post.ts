// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";

// --- Platform enum ---
export const PlatformEnum = z.enum(["twitter", "youtube", "rss"]);

// --- Media type enum ---
export const MediaTypeEnum = z.enum(["image", "video", "gif", "link"]);

// --- Author schema ---
export const AuthorSchema = z.object({
    handle: z.string().min(1).max(255),
    displayName: z.string().max(255).default(""),
});

// --- Content schema ---
export const ContentSchema = z.object({
    text: z.string().min(1).max(100_000),
    lang: z.string().length(2).optional(), // ISO 639-1
});

// --- Media schema ---
export const MediaSchema = z.object({
    type: MediaTypeEnum,
    url: z.string().url().max(2048),
    poster_url: z.string().url().max(2048).optional(),
    local_path: z.string().max(512).optional(),
    local_poster_path: z.string().max(512).optional(),
});

// --- Metrics schema ---
export const MetricsSchema = z.object({
    likes: z.number().int().nonnegative().optional(),
    reposts: z.number().int().nonnegative().optional(),
    replies: z.number().int().nonnegative().optional(),
});

// --- Timestamps schema ---
export const TimestampsSchema = z.object({
    created: z.string().datetime(), // ISO 8601
    scraped: z.string().datetime(), // ISO 8601
});

// --- Main NormalizedPost schema ---
export const NormalizedPostSchema = z.object({
    id: z.string().min(1).max(512),
    platform: PlatformEnum,
    author: AuthorSchema,
    content: ContentSchema,
    media: z.array(MediaSchema).max(20).optional(),
    metrics: MetricsSchema.optional(),
    timestamps: TimestampsSchema,
    raw_url: z.string().url().max(2048),
});

// --- Type exports ---
export type NormalizedPost = z.infer<typeof NormalizedPostSchema>;
export type Platform = z.infer<typeof PlatformEnum>;
export type MediaType = z.infer<typeof MediaTypeEnum>;
export type NormalizedMedia = z.infer<typeof MediaSchema>;
