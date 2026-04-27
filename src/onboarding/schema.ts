// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 — Onboarding wizard Zod schemas.
 *
 * Three shapes:
 *   - Archetype: a bundled template loaded from src/onboarding/archetypes/*.yaml
 *   - ResolvedProfile: the user's final selection after per-step edits; body
 *     of POST /api/v1/onboarding/apply
 *   - ApplyResult: response of the same endpoint
 *
 * Archetype and ResolvedProfile share most fields via `.shape` reuse — a
 * ResolvedProfile is "an Archetype with archetype_id + optional identity_name,
 * persona renamed to self_description for clarity at the API boundary."
 */

import { z } from "zod";

const ArchetypeIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
const InterestKeySchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const KeywordSchema = z.string().min(1).max(100);

export const ArchetypeTopicSchema = z.object({
    /** Kebab-case key used as layer3.interests record key. */
    id: InterestKeySchema,
    description: z.string().min(1).max(2000),
    weight: z.number().min(0).max(1).default(0.5),
    keywords: z.array(KeywordSchema).max(20).default([]),
});

export const ArchetypeSourceSchema = z.object({
    platform: z.string().min(1).max(32),
    source_type: z.enum(["account", "list"]),
    source_id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    priority: z.enum(["high", "medium", "low", "never_filter"]).default("high"),
    /** Score boost applied at L3. Positive = lift, negative = penalise. */
    boost: z.number().min(-1).max(1).default(0.1),
});

export const ArchetypeSchema = z.object({
    id: ArchetypeIdSchema,
    display_name: z.string().min(1).max(80),
    icon: z.string().min(1).max(8),
    description: z.string().min(1).max(300),
    /** Free-text persona — copied into identity.self_description at apply. */
    persona: z.string().max(500),
    topics: z.array(ArchetypeTopicSchema).min(0).max(12),
    /** L2 filter_out categories seeded for this archetype. */
    anti_preferences: z.array(KeywordSchema).max(10).default([]),
    preferred_sources: z.array(ArchetypeSourceSchema).max(10).default([]),
    /** L1 muted keywords seeded for this archetype. */
    blocked_patterns: z.array(z.string().min(1).max(500)).max(5).default([]),
    tone: z.enum(["serious", "casual", "technical", "mixed"]).default("mixed"),
});
export type Archetype = z.infer<typeof ArchetypeSchema>;

// ---------------------------------------------------------------------------
// Apply payload
// ---------------------------------------------------------------------------

export const ResolvedProfileSchema = z.object({
    archetype_id: ArchetypeIdSchema,
    /** Operator display name. Empty string allowed — treated as "no change". */
    identity_name: z.string().min(1).max(80).optional(),
    self_description: z.string().max(500),
    topics: z.array(ArchetypeTopicSchema).min(0).max(12),
    anti_preferences: z.array(KeywordSchema).max(10).default([]),
    preferred_sources: z.array(ArchetypeSourceSchema).max(10).default([]),
    blocked_patterns: z.array(z.string().min(1).max(500)).max(5).default([]),
    tone: z.enum(["serious", "casual", "technical", "mixed"]).default("mixed"),
});
export type ResolvedProfile = z.infer<typeof ResolvedProfileSchema>;

// ---------------------------------------------------------------------------
// Apply response
// ---------------------------------------------------------------------------

export const SeededCountsSchema = z.object({
    interests: z.number().int().nonnegative(),
    muted_keywords: z.number().int().nonnegative(),
    filter_out_categories: z.number().int().nonnegative(),
    source_priorities: z.number().int().nonnegative(),
});

export const ApplyResultSchema = z.object({
    ok: z.literal(true),
    operator_yaml_path: z.string(),
    filters_yaml_path: z.string(),
    operator_backup_timestamp: z.string().nullable(),
    filters_backup_timestamp: z.string().nullable(),
    seeded_counts: SeededCountsSchema,
    pii_warnings: z.array(z.string()).default([]),
    values_validator_rejections: z.number().int().nonnegative().default(0),
});
export type ApplyResult = z.infer<typeof ApplyResultSchema>;

export const ResetBodySchema = z.object({
    wipe_seeds: z.boolean().default(false),
});
