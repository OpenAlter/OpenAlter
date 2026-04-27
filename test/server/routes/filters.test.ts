// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 16 — filter dry-run route tests.
 *
 * Covers:
 *   - 400 on malformed body / text too short / text too long
 *   - 503 when deps.ollama is absent
 *   - Happy path returns the DryRunResult from runDryRun() (dep mocked)
 *   - 429 after 5 calls in a minute
 *   - No DB writes: test doesn't wire a DB, the route must not touch one
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../../../src/server/app.js";
import { filtersRouter } from "../../../src/server/routes/filters.js";
import { requireScope } from "../../../src/server/auth/scope_middleware.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";
import type { ConfigManager } from "../../../src/config/manager.js";
import type { OllamaClient } from "../../../src/llm/ollama_client.js";
import { DEFAULT_FILTERS_CONFIG, DEFAULT_OPERATOR_CONFIG } from "../../../src/config/defaults.js";

// Mock runDryRun — the route just marshals the result through.
vi.mock("../../../src/pipeline/dry_run.js", () => ({
    runDryRun: vi.fn(async () => ({
        l1: { passed: true, language: "en", dedupSkipped: true },
        l2: { attempted: true, passed: true, category: "analyza", sentiment: 0.5, confidence: 0.82 },
        l3: { attempted: true, scored: true, relevance: 0.71, summary: "relevant", ragSkipped: true },
        verdict: "shown" as const,
        elapsedMs: 42,
    })),
}));

const ADMIN_TOKEN = "test-admin-token";

function makeManager() {
    const operator = structuredClone(DEFAULT_OPERATOR_CONFIG);
    const filters = structuredClone(DEFAULT_FILTERS_CONFIG);
    return {
        getOperatorConfig: vi.fn(() => operator),
        getFiltersConfig: vi.fn(() => filters),
        update: vi.fn(),
        reload: vi.fn(),
    };
}

function makeApp(opts: { ollama?: OllamaClient | null } = {}): {
    app: Express;
    audit: { log: ReturnType<typeof vi.fn> };
} {
    const audit = { log: vi.fn() };
    const mgr = makeManager();
    const routeDeps: RouteDependencies = {
        db: {} as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        configManager: mgr as unknown as ConfigManager,
        ollama: opts.ollama === null ? undefined : (opts.ollama ?? ({} as OllamaClient)),
    };
    const deps: AppDependencies = {
        config: { port: 0, host: "127.0.0.1", api_token: ADMIN_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/filters", requireScope("admin"), filtersRouter(routeDeps));
        },
    };
    return { app: createApp(deps), audit };
}

function authed(app: Express, method: "post", path: string) {
    return request(app)[method](path).set("Authorization", `Bearer ${ADMIN_TOKEN}`);
}

describe("filters dry-run route", () => {
    it("happy path → 200 with verdict", async () => {
        const { app, audit } = makeApp();
        const res = await authed(app, "post", "/api/v1/filters/dry-run").send({
            text: "Tweet about AI safety research.",
        });
        expect(res.status).toBe(200);
        expect(res.body.verdict).toBe("shown");
        expect(res.body.l3.relevance).toBe(0.71);
        expect(audit.log).toHaveBeenCalledWith(
            "operator",
            "filters.dry_run",
            "/api/v1/filters/dry-run",
            expect.objectContaining({ verdict: "shown" }),
        );
    });

    it("missing text → 400", async () => {
        const { app } = makeApp();
        const res = await authed(app, "post", "/api/v1/filters/dry-run").send({});
        expect(res.status).toBe(400);
    });

    it("empty text → 400", async () => {
        const { app } = makeApp();
        const res = await authed(app, "post", "/api/v1/filters/dry-run").send({ text: "" });
        expect(res.status).toBe(400);
    });

    it("text > 10 000 chars → 400", async () => {
        const { app } = makeApp();
        const res = await authed(app, "post", "/api/v1/filters/dry-run").send({
            text: "a".repeat(10001),
        });
        expect(res.status).toBe(400);
    });

    it("ollama missing → 503", async () => {
        const { app } = makeApp({ ollama: null });
        const res = await authed(app, "post", "/api/v1/filters/dry-run").send({ text: "x" });
        expect(res.status).toBe(503);
    });

    it("6th call in a minute → 429 with Retry-After", async () => {
        const { app } = makeApp();
        for (let i = 0; i < 5; i++) {
            const r = await authed(app, "post", "/api/v1/filters/dry-run").send({ text: "x" });
            expect(r.status).toBe(200);
        }
        const sixth = await authed(app, "post", "/api/v1/filters/dry-run").send({ text: "x" });
        expect(sixth.status).toBe(429);
        expect(sixth.headers["retry-after"]).toBeDefined();
    });
});
