// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 17 M3b — merge helpers unit tests.
 */
import { describe, expect, it } from "vitest";
import {
    mergeStringSet,
    mergeInterestsRecord,
    toneToCommunicationValues,
} from "../../src/onboarding/merge.js";

describe("mergeStringSet", () => {
    it("dedupes additions already present", () => {
        const { result, added } = mergeStringSet(["a", "b"], ["b", "c"]);
        expect(result).toEqual(["a", "b", "c"]);
        expect(added).toEqual(["c"]);
    });

    it("preserves insertion order of existing", () => {
        const { result } = mergeStringSet(["z", "a", "m"], ["b"]);
        expect(result).toEqual(["z", "a", "m", "b"]);
    });

    it("identity on empty additions", () => {
        const { result, added } = mergeStringSet(["a"], []);
        expect(result).toEqual(["a"]);
        expect(added).toEqual([]);
    });

    it("noop across repeated invocations (idempotency)", () => {
        const first = mergeStringSet(["a"], ["b"]);
        const second = mergeStringSet(first.result, ["b"]);
        expect(second.result).toEqual(["a", "b"]);
        expect(second.added).toEqual([]);
    });
});

describe("mergeInterestsRecord", () => {
    it("inserts NEW topic ids with their fields", () => {
        const { result, upsertedKeys } = mergeInterestsRecord({}, [
            { id: "ds", description: "Distributed systems", weight: 0.8, keywords: ["raft"] },
        ]);
        expect(result["ds"].description).toBe("Distributed systems");
        expect(result["ds"].keywords).toEqual(["raft"]);
        expect(upsertedKeys).toEqual(["ds"]);
    });

    it("overwrites description/weight but union-merges keywords for existing ids", () => {
        const existing = {
            ds: { description: "Old", weight: 0.5, keywords: ["raft", "paxos"] },
        };
        const { result, upsertedKeys } = mergeInterestsRecord(existing, [
            { id: "ds", description: "New", weight: 0.9, keywords: ["paxos", "crdt"] },
        ]);
        expect(result["ds"].description).toBe("New");
        expect(result["ds"].weight).toBe(0.9);
        expect(result["ds"].keywords).toEqual(["raft", "paxos", "crdt"]);
        expect(upsertedKeys).toEqual([]);
    });

    it("preserves unrelated existing interests", () => {
        const existing = {
            cooking: { description: "Cooking", weight: 0.3, keywords: [] },
        };
        const { result } = mergeInterestsRecord(existing, [
            { id: "ds", description: "DS", weight: 0.8, keywords: [] },
        ]);
        expect(result["cooking"]).toBeDefined();
        expect(result["ds"]).toBeDefined();
    });

    it("empty topics leaves record unchanged", () => {
        const existing = {
            x: { description: "x", weight: 0.5, keywords: ["a"] },
        };
        const { result, upsertedKeys } = mergeInterestsRecord(existing, []);
        expect(result).toEqual(existing);
        expect(upsertedKeys).toEqual([]);
    });
});

describe("toneToCommunicationValues", () => {
    it("mixed returns empty (no forced bias)", () => {
        expect(toneToCommunicationValues("mixed")).toEqual([]);
    });

    it("serious/casual/technical return non-empty value arrays", () => {
        expect(toneToCommunicationValues("serious").length).toBeGreaterThan(0);
        expect(toneToCommunicationValues("casual").length).toBeGreaterThan(0);
        expect(toneToCommunicationValues("technical").length).toBeGreaterThan(0);
    });
});
