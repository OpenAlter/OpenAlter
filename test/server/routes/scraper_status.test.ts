// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 14 Module 4 — Scraper Status Route Tests (8 tests)
 *
 * Tests GET /api/v1/scraper/status endpoint.
 * Follows existing route test pattern from system.test.ts.
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../../src/server/app.js";
import { scraperStatusRouter } from "../../../src/server/routes/scraper_status.js";
import type { AppDependencies } from "../../../src/server/types.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

const TEST_TOKEN = "test-token-scraper-14";

function createTestApp(adapterOverride?: Record<string, unknown>) {
    const adapter = adapterOverride ?? {
        name: "file",
        healthCheck: vi.fn().mockResolvedValue({ ok: true, message: "incoming dir exists" }),
        scrape: vi.fn(),
    };

    const audit = { log: vi.fn() };

    const routeDeps: RouteDependencies = {
        db: {} as unknown as RouteDependencies["db"],
        audit: audit as unknown as RouteDependencies["audit"],
        adapter: adapter as unknown as RouteDependencies["adapter"],
    };

    const deps: AppDependencies = {
        config: { port: 3000, host: "127.0.0.1", api_token: TEST_TOKEN, cors_origins: [] },
        audit: audit as unknown as AppDependencies["audit"],
        db: {} as unknown as AppDependencies["db"],
        scheduler: {} as unknown as AppDependencies["scheduler"],
        registerRoutes: (app) => {
            app.use("/api/v1/scraper", scraperStatusRouter(routeDeps));
        },
    };

    return createApp(deps);
}

function authGet(app: ReturnType<typeof createApp>, path: string) {
    return request(app).get(path).set("Authorization", `Bearer ${TEST_TOKEN}`);
}

describe("Shell 14 M4 — Scraper Status Routes", () => {
    // Test #1: FileAdapter → adapter: 'file'
    it("#1: returns adapter type 'file' for FileAdapter", async () => {
        const app = createTestApp();
        const res = await authGet(app, "/api/v1/scraper/status");
        expect(res.status).toBe(200);
        expect(res.body.adapter).toBe("file");
        expect(res.body.dockerAvailable).toBe(false);
        expect(res.body.imageFound).toBe(false);
        expect(res.body.sessionStatus).toBe("idle");
    });

    // Test #2: DockerAdapter → adapter: 'docker', dockerAvailable: true
    it("#2: returns docker adapter info for DockerAdapter", async () => {
        const dockerAdapter = {
            name: "docker",
            healthCheck: vi.fn().mockResolvedValue({
                ok: true,
                message: "Docker ready: openalter-scraper:latest",
            }),
            scrape: vi.fn(),
            getSessionStatus: vi.fn().mockReturnValue("idle"),
            getLastSessionResult: vi.fn().mockReturnValue({
                status: "completed",
                postsReceived: 42,
                credentialExpired: false,
            }),
        };

        const app = createTestApp(dockerAdapter);
        const res = await authGet(app, "/api/v1/scraper/status");

        expect(res.status).toBe(200);
        expect(res.body.adapter).toBe("docker");
        expect(res.body.dockerAvailable).toBe(true);
        expect(res.body.imageFound).toBe(true);
    });

    // Test #3: sessionStatus 'idle' initially
    it("#3: returns sessionStatus 'idle' initially", async () => {
        const dockerAdapter = {
            name: "docker",
            healthCheck: vi.fn().mockResolvedValue({ ok: true, message: "ok" }),
            scrape: vi.fn(),
            getSessionStatus: vi.fn().mockReturnValue("idle"),
            getLastSessionResult: vi.fn().mockReturnValue(undefined),
        };

        const app = createTestApp(dockerAdapter);
        const res = await authGet(app, "/api/v1/scraper/status");

        expect(res.body.sessionStatus).toBe("idle");
        expect(res.body.lastSessionResult).toBeUndefined();
    });

    // Test #4: lastSessionResult present after run
    it("#4: returns lastSessionResult when available", async () => {
        const dockerAdapter = {
            name: "docker",
            healthCheck: vi.fn().mockResolvedValue({ ok: true, message: "ok" }),
            scrape: vi.fn(),
            getSessionStatus: vi.fn().mockReturnValue("idle"),
            getLastSessionResult: vi.fn().mockReturnValue({
                status: "completed",
                postsReceived: 42,
                credentialExpired: false,
            }),
        };

        const app = createTestApp(dockerAdapter);
        const res = await authGet(app, "/api/v1/scraper/status");

        expect(res.body.lastSessionResult).toBeDefined();
        expect(res.body.lastSessionResult.postsReceived).toBe(42);
        expect(res.body.lastSessionResult.status).toBe("completed");
    });

    // Test #5: dockerAvailable false when healthCheck fails
    it("#5: dockerAvailable false when Docker not installed", async () => {
        const dockerAdapter = {
            name: "docker",
            healthCheck: vi.fn().mockResolvedValue({
                ok: false,
                message: "Docker not available",
            }),
            scrape: vi.fn(),
            getSessionStatus: vi.fn().mockReturnValue("idle"),
            getLastSessionResult: vi.fn().mockReturnValue(undefined),
        };

        const app = createTestApp(dockerAdapter);
        const res = await authGet(app, "/api/v1/scraper/status");

        expect(res.body.dockerAvailable).toBe(false);
        expect(res.body.imageFound).toBe(false);
    });

    // Test #6: requires auth token
    it("#6: returns 401 without auth token", async () => {
        const app = createTestApp();
        const res = await request(app).get("/api/v1/scraper/status");
        expect(res.status).toBe(401);
    });

    // Test #7: Dashboard structural test — SystemPage imports useScraperStatus
    it("#7: SystemPage imports useScraperStatus (structural)", async () => {
        const fs = await import("node:fs");
        const systemPageContent = fs.readFileSync(
            new URL("../../../dashboard/src/pages/SystemPage.tsx", import.meta.url),
            "utf8",
        );
        expect(systemPageContent).toContain("useScraperStatus");
        expect(systemPageContent).toContain("ScraperStatusPanel");
    });

    // Test #8: dockerAvailable true when image not found but Docker works
    it("#8: dockerAvailable true when image not found but Docker CLI works", async () => {
        const dockerAdapter = {
            name: "docker",
            healthCheck: vi.fn().mockResolvedValue({
                ok: false,
                message: "Docker available but image not found",
            }),
            scrape: vi.fn(),
            getSessionStatus: vi.fn().mockReturnValue("idle"),
            getLastSessionResult: vi.fn().mockReturnValue(undefined),
        };

        const app = createTestApp(dockerAdapter);
        const res = await authGet(app, "/api/v1/scraper/status");

        // Docker CLI is available (message contains "image not found")
        expect(res.body.dockerAvailable).toBe(true);
        // But the specific image was not found
        expect(res.body.imageFound).toBe(false);
    });
});
