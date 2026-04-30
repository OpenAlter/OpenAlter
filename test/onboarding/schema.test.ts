// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 M1 — Zod schema unit tests.
 *
 * Covers:
 *   - Archetype + ResolvedProfile boundary validation
 *   - ApplyResult shape
 *   - Backward compatibility: existing operator.yaml without onboarding:
 *     section or identity.self_description still parses.
 */
import { describe, it, expect } from "vitest";
import {
    ArchetypeSchema,
    ResolvedProfileSchema,
    ApplyResultSchema,
} from "../../src/onboarding/schema.js";
import { OperatorConfigSchema } from "../../src/config/schemas.js";

const VALID_ARCHETYPE = {
    id: "tech-researcher",
    display_name: "Tech Researcher",
    icon: "🔬",
    description: "Deep technical reading — papers, engineering blogs, specs.",
    persona: "Software engineer focused on distributed systems and security.",
    topics: [
        {
            id: "distributed-systems",
            description: "Papers, blogs, practitioner posts on distributed systems.",
            weight: 0.8,
            keywords: ["consensus", "raft", "paxos"],
        },
    ],
    anti_preferences: ["crypto pump"],
    preferred_sources: [
        {
            platform: "twitter",
            source_type: "account" as const,
            source_id: "123456",
            name: "@danluu",
            priority: "high" as const,
            boost: 0.2,
        },
    ],
    blocked_patterns: ["follow for follow"],
    tone: "technical" as const,
};

describe("ArchetypeSchema", () => {
    it("accepts a fully populated archetype", () => {
        const parsed = ArchetypeSchema.parse(VALID_ARCHETYPE);
        expect(parsed.id).toBe("tech-researcher");
        expect(parsed.topics).toHaveLength(1);
    });

    it("rejects archetype id with uppercase or leading digit", () => {
        expect(ArchetypeSchema.safeParse({ ...VALID_ARCHETYPE, id: "Tech" }).success).toBe(false);
        expect(ArchetypeSchema.safeParse({ ...VALID_ARCHETYPE, id: "1tech" }).success).toBe(false);
        expect(ArchetypeSchema.safeParse({ ...VALID_ARCHETYPE, id: "a" }).success).toBe(false);
    });

    it("rejects persona longer than 500 chars", () => {
        const persona = "x".repeat(501);
        expect(ArchetypeSchema.safeParse({ ...VALID_ARCHETYPE, persona }).success).toBe(false);
    });

    it("caps topics at 12", () => {
        const topics = Array.from({ length: 13 }, (_, i) => ({
            id: `topic-${i}`,
            description: "x",
        }));
        expect(ArchetypeSchema.safeParse({ ...VALID_ARCHETYPE, topics }).success).toBe(false);
    });

    it("defaults missing topic weight/keywords", () => {
        const parsed = ArchetypeSchema.parse({
            ...VALID_ARCHETYPE,
            topics: [{ id: "x", description: "y" }],
        });
        expect(parsed.topics[0].weight).toBe(0.5);
        expect(parsed.topics[0].keywords).toEqual([]);
    });

    it("rejects preferred_sources source_type outside enum", () => {
        expect(ArchetypeSchema.safeParse({
            ...VALID_ARCHETYPE,
            preferred_sources: [{
                ...VALID_ARCHETYPE.preferred_sources[0],
                source_type: "channel",
            }],
        }).success).toBe(false);
    });
});

describe("ResolvedProfileSchema", () => {
    const VALID_PROFILE = {
        archetype_ids: ["tech-researcher"],
        identity_name: "Alex",
        self_description: VALID_ARCHETYPE.persona,
        topics: VALID_ARCHETYPE.topics,
        anti_preferences: VALID_ARCHETYPE.anti_preferences,
        preferred_sources: VALID_ARCHETYPE.preferred_sources,
        blocked_patterns: VALID_ARCHETYPE.blocked_patterns,
        tone: VALID_ARCHETYPE.tone,
    };

    it("accepts a fully populated profile", () => {
        expect(ResolvedProfileSchema.parse(VALID_PROFILE).archetype_ids).toEqual([
            "tech-researcher",
        ]);
    });

    it("identity_name is optional (blank archetype path)", () => {
        const { identity_name: _, ...rest } = VALID_PROFILE;
        expect(ResolvedProfileSchema.parse(rest).identity_name).toBeUndefined();
    });

    it("rejects empty identity_name string (min 1)", () => {
        expect(ResolvedProfileSchema.safeParse({ ...VALID_PROFILE, identity_name: "" }).success).toBe(false);
    });
});

describe("ApplyResultSchema", () => {
    it("accepts a minimal success payload with defaults filled in", () => {
        const parsed = ApplyResultSchema.parse({
            ok: true,
            operator_yaml_path: "/tmp/operator.yaml",
            filters_yaml_path: "/tmp/filters.yaml",
            operator_backup_timestamp: "2026-04-22T10-00-00.000Z",
            filters_backup_timestamp: null,
            seeded_counts: {
                interests: 3,
                muted_keywords: 1,
                filter_out_categories: 0,
                source_priorities: 2,
            },
        });
        expect(parsed.pii_warnings).toEqual([]);
        expect(parsed.values_validator_rejections).toBe(0);
    });
});

describe("OperatorConfigSchema backward compat", () => {
    it("legacy operator.yaml without identity.self_description or onboarding still parses", () => {
        const legacy = {
            security: { network_mode: "local_only" as const, allowed_endpoints: [] },
            models: { l2: "llama3.2:3b", l3: "llama3.1:8b", l3_validator: null, embedding: "nomic-embed-text" },
            dashboard: { bind_address: "127.0.0.1", port: 3847 },
            identity: { name: "Alex", values: { epistemic: ["truth"] } },
        };
        const parsed = OperatorConfigSchema.parse(legacy);
        expect(parsed.identity.self_description).toBe("");
        expect(parsed.onboarding.completed_at).toBeNull();
        expect(parsed.onboarding.archetype_id).toBeNull();
    });

    it("onboarding.completed_at must be ISO8601 when set", () => {
        const legacy = {
            security: { network_mode: "local_only" as const, allowed_endpoints: [] },
            models: { l2: "x", l3: "x", l3_validator: null, embedding: "x" },
            dashboard: { bind_address: "127.0.0.1", port: 3847 },
            onboarding: { completed_at: "not-a-date", archetype_id: "tech-researcher" },
        };
        expect(OperatorConfigSchema.safeParse(legacy).success).toBe(false);
    });
});
