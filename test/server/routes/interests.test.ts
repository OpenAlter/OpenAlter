// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — interests CRUD tests.
 *
 * Covers:
 *   - GET lists current interests from configManager
 *   - PUT creates with valid body; invalid name → 400; invalid schema → 400
 *   - PUT writes through configManager.update("filters", …) and reload
 *   - DELETE removes existing; missing name → 404
 *   - Audit rows emitted on mutation paths
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../../../src/server/app.js";
import { interestsRouter } from "../../../src/server/routes/interests.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import type { ConfigManager, ConfigUpdateResult } from "../../../src/config/manager.js";
import { DEFAULT_FILTERS_CONFIG } from "../../../src/config/defaults.js";
import type { FiltersConfig } from "../../../src/config/schemas.js";

const ADMIN_TOKEN = "test-admin-token";

type Mock = ReturnType<typeof vi.fn>;

function makeManager(initial: FiltersConfig = structuredClone(DEFAULT_FILTERS_CONFIG)) {
    let filters = initial;
    const mgr = {
        getFiltersConfig: vi.fn(() => filters),
        update: vi.fn(async (_file: string, patch: (draft: unknown) => unknown) => {
            const draft = structuredClone(filters);
            const out = patch(draft) as FiltersConfig;
            filters = out;
            return { success: true as const, warnings: [] } satisfies ConfigUpdateResult;
        }),
        reload: vi.fn(async () => ({ success: true as const, warnings: [] })),
        getOperatorConfig: vi.fn(() => ({})),
    };
    return { mgr, getState: () => filters };
}

function makeApp(mgr: ReturnType<typeof makeManager>["mgr"], audit?: { log: Mock }): Express {
    const auditDep = audit ?? { log: vi.fn() };
    const routeDeps: RouteDependencies = {
        db: {} as unknown as RouteDependencies["db"],
        audit: auditDep as unknown as RouteDependencies["audit"],
        configManager: mgr as unknown as ConfigManager,
    };
    const deps: AppDependencies = {
        config: { port: 0, host: "127.0.0.1", api_token: ADMIN_TOKEN, cors_origins: [] },
        audit: auditDep as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/filters/interests", requireScope("admin"), interestsRouter(routeDeps));
        },
    };
    return createApp(deps);
}

function authed(app: Express, method: "get" | "put" | "delete", path: string) {
    return request(app)[method](path).set("Authorization", `Bearer ${ADMIN_TOKEN}`);
}

describe("interests router", () => {
    describe("GET /api/v1/filters/interests", () => {
        it("returns current interests map", async () => {
            const initial = structuredClone(DEFAULT_FILTERS_CONFIG);
            initial.layer3.interests = {
                "ai-safety": { description: "AI safety posts", weight: 0.5, keywords: ["alignment"] },
            };
            const { mgr } = makeManager(initial);
            const app = makeApp(mgr);
            const res = await authed(app, "get", "/api/v1/filters/interests");
            expect(res.status).toBe(200);
            expect(res.body.interests["ai-safety"]).toMatchObject({
                description: "AI safety posts",
                keywords: ["alignment"],
            });
        });

        it("401 without auth", async () => {
            const { mgr } = makeManager();
            const app = makeApp(mgr);
            const res = await request(app).get("/api/v1/filters/interests");
            expect(res.status).toBe(401);
        });
    });

    describe("PUT /api/v1/filters/interests/:name", () => {
        it("creates a new interest and persists via configManager.update('filters', …)", async () => {
            const { mgr, getState } = makeManager();
            const audit: { log: Mock } = { log: vi.fn() };
            const app = makeApp(mgr, audit);
            const res = await authed(app, "put", "/api/v1/filters/interests/ai-safety").send({
                description: "AI safety and alignment research",
                weight: 0.5,
                keywords: ["alignment", "interpretability"],
            });
            expect(res.status).toBe(200);
            expect(res.body.ok).toBe(true);
            expect(mgr.update).toHaveBeenCalledTimes(1);
            expect(mgr.update.mock.calls[0][0]).toBe("filters");
            expect(mgr.reload).toHaveBeenCalledTimes(1);
            expect(getState().layer3.interests["ai-safety"].keywords).toEqual([
                "alignment",
                "interpretability",
            ]);
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "filters.interest.put",
                "ai-safety",
                expect.objectContaining({ keywords: 2 }),
            );
        });

        it("invalid name → 400", async () => {
            const { mgr } = makeManager();
            const app = makeApp(mgr);
            const res = await authed(app, "put", "/api/v1/filters/interests/-leading-hyphen").send({
                description: "x",
                weight: 0.5,
                keywords: [],
            });
            expect(res.status).toBe(400);
            expect(mgr.update).not.toHaveBeenCalled();
        });

        it("invalid body (empty description) → 400", async () => {
            const { mgr } = makeManager();
            const app = makeApp(mgr);
            const res = await authed(app, "put", "/api/v1/filters/interests/topic").send({
                description: "",
                weight: 0.5,
                keywords: [],
            });
            expect(res.status).toBe(400);
            expect(mgr.update).not.toHaveBeenCalled();
        });

        it("existing interest is replaced, not merged", async () => {
            const initial = structuredClone(DEFAULT_FILTERS_CONFIG);
            initial.layer3.interests = {
                topic: { description: "old", weight: 0.5, keywords: ["a", "b"] },
            };
            const { mgr, getState } = makeManager(initial);
            const app = makeApp(mgr);
            const res = await authed(app, "put", "/api/v1/filters/interests/topic").send({
                description: "new",
                weight: 0.5,
                keywords: [],
            });
            expect(res.status).toBe(200);
            expect(getState().layer3.interests.topic).toEqual({
                description: "new",
                weight: 0.5,
                keywords: [],
            });
        });
    });

    describe("DELETE /api/v1/filters/interests/:name", () => {
        it("removes existing interest", async () => {
            const initial = structuredClone(DEFAULT_FILTERS_CONFIG);
            initial.layer3.interests = {
                "to-delete": { description: "x", weight: 0.5, keywords: [] },
            };
            const { mgr, getState } = makeManager(initial);
            const audit: { log: Mock } = { log: vi.fn() };
            const app = makeApp(mgr, audit);
            const res = await authed(app, "delete", "/api/v1/filters/interests/to-delete");
            expect(res.status).toBe(200);
            expect(res.body.ok).toBe(true);
            expect(getState().layer3.interests).not.toHaveProperty("to-delete");
            expect(audit.log).toHaveBeenCalledWith(
                "operator",
                "filters.interest.delete",
                "to-delete",
                expect.any(Object),
            );
        });

        it("missing → 404, no write", async () => {
            const { mgr } = makeManager();
            const app = makeApp(mgr);
            const res = await authed(app, "delete", "/api/v1/filters/interests/nobody");
            expect(res.status).toBe(404);
            expect(mgr.update).not.toHaveBeenCalled();
        });
    });
});
