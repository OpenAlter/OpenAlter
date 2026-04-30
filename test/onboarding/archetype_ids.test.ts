// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import {
    getArchetypeIds,
    getPrimaryArchetypeId,
    isImportedProfile,
    isPathBSentinel,
    RESERVED_ARCHETYPE_IDS,
} from "../../src/onboarding/archetype_ids.js";

describe("archetype_ids helpers", () => {
    describe("getArchetypeIds", () => {
        it("returns archetype_ids when populated", () => {
            const op = {
                onboarding: { archetype_ids: ["science-research", "technology"] },
            };
            expect(getArchetypeIds(op)).toEqual([
                "science-research",
                "technology",
            ]);
        });

        it("falls back to legacy archetype_id when archetype_ids is empty (v0.4.0 instance)", () => {
            const op = {
                onboarding: {
                    archetype_ids: [],
                    archetype_id: "tech-researcher",
                },
            };
            expect(getArchetypeIds(op)).toEqual(["tech-researcher"]);
        });

        it("falls back to legacy archetype_id when archetype_ids is absent", () => {
            const op = { onboarding: { archetype_id: "tech-researcher" } };
            expect(getArchetypeIds(op)).toEqual(["tech-researcher"]);
        });

        it("returns empty array when neither field is set (never onboarded)", () => {
            expect(getArchetypeIds({})).toEqual([]);
            expect(getArchetypeIds({ onboarding: {} })).toEqual([]);
            expect(
                getArchetypeIds({ onboarding: { archetype_id: null } }),
            ).toEqual([]);
        });

        it("prefers archetype_ids when both fields are present (new shape wins)", () => {
            const op = {
                onboarding: {
                    archetype_ids: ["science-research"],
                    archetype_id: "tech-researcher",
                },
            };
            expect(getArchetypeIds(op)).toEqual(["science-research"]);
        });
    });

    describe("getPrimaryArchetypeId", () => {
        it("returns first ID from the array", () => {
            const op = {
                onboarding: { archetype_ids: ["technology", "history"] },
            };
            expect(getPrimaryArchetypeId(op)).toBe("technology");
        });

        it("returns null when never onboarded", () => {
            expect(getPrimaryArchetypeId({})).toBeNull();
        });
    });

    describe("isImportedProfile", () => {
        it("returns true for any imported-* sentinel", () => {
            expect(
                isImportedProfile({
                    onboarding: { archetype_ids: ["imported-chatgpt"] },
                }),
            ).toBe(true);
            expect(
                isImportedProfile({
                    onboarding: { archetype_ids: ["imported-claude"] },
                }),
            ).toBe(true);
            expect(
                isImportedProfile({
                    onboarding: { archetype_ids: ["imported-other"] },
                }),
            ).toBe(true);
        });

        it("returns false for category IDs", () => {
            expect(
                isImportedProfile({
                    onboarding: { archetype_ids: ["technology"] },
                }),
            ).toBe(false);
        });

        it("returns false for blank", () => {
            expect(
                isImportedProfile({ onboarding: { archetype_ids: ["blank"] } }),
            ).toBe(false);
        });
    });

    describe("isPathBSentinel", () => {
        it("matches imported-* IDs only", () => {
            expect(isPathBSentinel("imported-chatgpt")).toBe(true);
            expect(isPathBSentinel("imported-claude")).toBe(true);
            expect(isPathBSentinel("imported-other")).toBe(true);
            expect(isPathBSentinel("blank")).toBe(false);
            expect(isPathBSentinel("technology")).toBe(false);
        });
    });

    describe("RESERVED_ARCHETYPE_IDS", () => {
        it("exposes the four sentinel IDs", () => {
            expect(RESERVED_ARCHETYPE_IDS.BLANK).toBe("blank");
            expect(RESERVED_ARCHETYPE_IDS.IMPORTED_CHATGPT).toBe(
                "imported-chatgpt",
            );
            expect(RESERVED_ARCHETYPE_IDS.IMPORTED_CLAUDE).toBe(
                "imported-claude",
            );
            expect(RESERVED_ARCHETYPE_IDS.IMPORTED_OTHER).toBe("imported-other");
        });
    });
});
