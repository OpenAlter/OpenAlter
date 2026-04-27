// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 8 Module 2 — Values Status Route Tests
 *
 * Covers GET /api/v1/values:
 * - Cold-start cache shape (empty, inactive).
 * - Populated cache round-trip (values, warnings, lastError).
 * - Active + warnings combo (partial silent rejection).
 * - All-rejected path (active: false with non-empty warnings) — Verification §4.
 */
import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import {
    valuesRouter,
    setCachedValuesStatus,
    getCachedValuesStatus,
    type ValuesStatus,
} from "../../../src/server/routes/values.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const emptyStatus = (): ValuesStatus => ({
    active: false,
    categories: [],
    counts: { epistemic: 0, deliberative: 0, ethical_boundaries: 0, communication: 0 },
    values: { epistemic: [], deliberative: [], ethical_boundaries: [], communication: [] },
    warnings: [],
    lastError: null,
});

function buildApp() {
    const app = express();
    // deps are unused by valuesRouter — the cache is module-global
    app.use("/api/v1/values", valuesRouter({} as RouteDependencies));
    return app;
}

describe("Shell 8 M2: Values Status Route", () => {
    beforeEach(() => {
        setCachedValuesStatus(emptyStatus());
    });

    it("cold start returns inactive shape with empty values, warnings, and null lastError", async () => {
        const app = buildApp();
        const res = await request(app).get("/api/v1/values");
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            active: false,
            categories: [],
            counts: { epistemic: 0, deliberative: 0, ethical_boundaries: 0, communication: 0 },
            values: { epistemic: [], deliberative: [], ethical_boundaries: [], communication: [] },
            warnings: [],
            lastError: null,
        });
    });

    it("reflects setCachedValuesStatus with validated values, counts, and warnings", async () => {
        setCachedValuesStatus({
            active: true,
            categories: ["epistemic", "deliberative"],
            counts: { epistemic: 2, deliberative: 1, ethical_boundaries: 0, communication: 0 },
            values: {
                epistemic: ["Peer review over popularity", "Evidence over anecdote"],
                deliberative: ["Steelman before rejecting"],
                ethical_boundaries: [],
                communication: [],
            },
            warnings: [],
            lastError: null,
        });

        const app = buildApp();
        const res = await request(app).get("/api/v1/values");
        expect(res.status).toBe(200);
        expect(res.body.active).toBe(true);
        expect(res.body.categories).toEqual(["epistemic", "deliberative"]);
        expect(res.body.values.epistemic).toHaveLength(2);
        expect(res.body.values.epistemic[0]).toBe("Peer review over popularity");
        expect(res.body.warnings).toEqual([]);
        expect(res.body.lastError).toBeNull();
    });

    it("surfaces warnings when some values were silently rejected", async () => {
        setCachedValuesStatus({
            active: true,
            categories: ["epistemic"],
            counts: { epistemic: 1, deliberative: 0, ethical_boundaries: 0, communication: 0 },
            values: {
                epistemic: ["Weight arguments above credentials"],
                deliberative: [],
                ethical_boundaries: [],
                communication: [],
            },
            warnings: [
                "epistemic: 1 of 2 values rejected — matched a forbidden prompt-injection pattern. See docs/values.md#validation.",
            ],
            lastError: null,
        });

        const app = buildApp();
        const res = await request(app).get("/api/v1/values");
        expect(res.body.active).toBe(true);
        expect(res.body.warnings).toHaveLength(1);
        expect(res.body.warnings[0]).toContain("epistemic");
        expect(res.body.warnings[0]).toContain("prompt-injection pattern");
    });

    it("Verification §4: all-rejected path — active false with non-empty warnings", async () => {
        setCachedValuesStatus({
            active: false,
            categories: [],
            counts: { epistemic: 0, deliberative: 0, ethical_boundaries: 0, communication: 0 },
            values: { epistemic: [], deliberative: [], ethical_boundaries: [], communication: [] },
            warnings: [
                "epistemic: 2 of 2 values rejected — matched a forbidden prompt-injection pattern. See docs/values.md#validation.",
            ],
            lastError: null,
        });

        const app = buildApp();
        const res = await request(app).get("/api/v1/values");
        expect(res.body.active).toBe(false);
        expect(res.body.warnings.length).toBeGreaterThan(0);
    });

    it("getCachedValuesStatus returns the same object the route serves", () => {
        const s: ValuesStatus = {
            active: true,
            categories: ["communication"],
            counts: { epistemic: 0, deliberative: 0, ethical_boundaries: 0, communication: 1 },
            values: { epistemic: [], deliberative: [], ethical_boundaries: [], communication: ["Measured tone"] },
            warnings: [],
            lastError: null,
        };
        setCachedValuesStatus(s);
        expect(getCachedValuesStatus()).toEqual(s);
    });
});
