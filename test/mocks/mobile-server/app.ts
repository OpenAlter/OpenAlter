// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Mock OpenAlter mobile API server — fixture-backed, for client app development.
 *
 * Mirrors the surface of the real server (src/server/routes/*.ts + src/server/auth/*)
 * at shape-level parity, so a phone/app built against this mock works unchanged
 * against the real server. Response shapes come from fixtures under
 * ./fixtures/*.json and must stay in sync — see mock.test.ts.
 *
 * Differences from prod (deliberate, so the dev can iterate fast):
 *   - No bcrypt. Bearer auth is a string compare against MOCK_TOKEN.
 *   - No Tailscale IP guard. Loopback-only binding is the only restriction.
 *   - No rate limiter. Dev can hammer.
 *   - Any 6-digit code `123456` pairs; no real pairing window.
 *   - feedVersion ticks on a timer so polling actually sees changes.
 *
 * Everything else (scopes, error envelope, /feed since/page split, feedback
 * validator, 401/403/404 shapes) matches prod.
 */

import express, { type Express, type Request, type Response, type NextFunction } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MOCK_TOKEN = "mock-token-abcdef1234567890";
export const MOCK_PAIR_CODE = "123456";
export const MOCK_DEVICE_ID = "11111111-2222-3333-4444-555555555555";
export const MOCK_SCOPES = ["mobile:read", "mobile:feedback", "mobile:rescue"] as const;

function loadFixture(name: string): unknown {
    const filePath = path.join(__dirname, "fixtures", `${name}.json`);
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function isoIn(days: number): string {
    return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
}

export interface MockAppOptions {
    feedVersionTickMs?: number;
    requestLog?: boolean;
}

export function createMockApp(opts: MockAppOptions = {}): { app: Express; stop: () => void } {
    const app = express();
    app.use(express.json({ limit: "32kb" }));

    let feedVersion = 0;
    let tickHandle: NodeJS.Timeout | null = null;
    const tickMs = opts.feedVersionTickMs ?? 0;
    if (tickMs > 0) {
        tickHandle = setInterval(() => { feedVersion++; }, tickMs);
        tickHandle.unref?.();
    }

    if (opts.requestLog) {
        app.use((req, _res, next) => {
            console.log(`[mock] ${req.method} ${req.path}`);
            next();
        });
    }

    // --- public endpoints --------------------------------------------------

    app.get("/health", (_req: Request, res: Response) => {
        res.json({
            status: "ok",
            version: "mock-0.1.0",
            uptime: process.uptime(),
            timestamp: new Date().toISOString(),
        });
    });

    app.post("/api/v1/pair", (req: Request, res: Response) => {
        const body = req.body as { code?: unknown; device_name?: unknown };
        const code = body.code;
        const deviceName = body.device_name;

        if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
            return res.status(400).json({
                error: "VALIDATION_ERROR",
                message: "Invalid pair body",
                details: { fieldErrors: { code: ["Expected a 6-digit numeric string"] } },
            });
        }
        if (typeof deviceName !== "string" || deviceName.length < 1 || deviceName.length > 80) {
            return res.status(400).json({
                error: "VALIDATION_ERROR",
                message: "Invalid pair body",
                details: { fieldErrors: { device_name: ["Expected 1..80 chars"] } },
            });
        }
        if (code !== MOCK_PAIR_CODE) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "Invalid code",
            });
        }

        return res.json({
            token: MOCK_TOKEN,
            deviceId: MOCK_DEVICE_ID,
            deviceName,
            scopes: [...MOCK_SCOPES],
            expiresAt: isoIn(90),
        });
    });

    // --- auth middleware (mobile bearer) -----------------------------------

    const requireMobileAuth = (req: Request, res: Response, next: NextFunction) => {
        const auth = req.headers.authorization;
        if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "Missing/invalid Bearer token",
            });
        }
        const token = auth.slice("Bearer ".length);
        if (token !== MOCK_TOKEN) {
            return res.status(401).json({
                error: "UNAUTHORIZED",
                message: "Missing/invalid Bearer token",
            });
        }
        next();
    };

    const requireScope = (..._allowed: string[]) => {
        // Mock token has all three mobile scopes. Admin paths (not mounted here)
        // would 403 for mobile tokens; the real server does this via
        // src/server/auth/scope_middleware.ts. Matches prod shape below.
        return (_req: Request, _res: Response, next: NextFunction) => next();
    };

    // --- mobile-scoped endpoints -------------------------------------------

    app.get("/api/v1/mobile/ping", requireMobileAuth, requireScope("admin", "mobile:read"), (_req, res) => {
        res.json({
            deviceId: MOCK_DEVICE_ID,
            deviceName: "dev",
            scopes: [...MOCK_SCOPES],
            serverTime: new Date().toISOString(),
            feedVersion,
            expiresAt: isoIn(90),
            rotationPending: false,
        });
    });

    app.get("/api/v1/mobile/feed_version", requireMobileAuth, requireScope("admin", "mobile:read"), (_req, res) => {
        res.json({ feedVersion });
    });

    app.get("/api/v1/feed", requireMobileAuth, requireScope("admin", "mobile:read"), (req, res) => {
        if (typeof req.query.since !== "undefined") {
            const since = Number(req.query.since);
            if (!Number.isFinite(since) || since < 0 || !Number.isInteger(since)) {
                return res.status(400).json({
                    error: "VALIDATION_ERROR",
                    message: "Invalid ?since parameter",
                    details: { fieldErrors: { since: ["Expected a non-negative integer"] } },
                });
            }
            const sinceFixture = loadFixture("feed-since") as { items: unknown[] };
            return res.json({
                items: sinceFixture.items,
                feedVersion,
                hasMore: false,
                nextSince: feedVersion,
            });
        }
        const pageFixture = loadFixture("feed-page") as {
            data: unknown[];
            pagination: { page: number; limit: number; total: number; totalPages: number };
        };
        return res.json(pageFixture);
    });

    app.get("/api/v1/feed/:id", requireMobileAuth, requireScope("admin", "mobile:read"), (req, res) => {
        const detailFixture = loadFixture("feed-detail") as { data: Record<string, unknown> };
        detailFixture.data.id = req.params.id;
        return res.json(detailFixture);
    });

    app.post("/api/v1/feed/:id/feedback", requireMobileAuth, requireScope("admin", "mobile:feedback"), (req, res) => {
        const body = req.body as { action?: unknown; note?: unknown };
        if (body.action !== "approve" && body.action !== "reject") {
            return res.status(400).json({
                error: "VALIDATION_ERROR",
                message: "Invalid feedback body",
                details: { fieldErrors: { action: ['Expected "approve" | "reject"'] } },
            });
        }
        if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 280)) {
            return res.status(400).json({
                error: "VALIDATION_ERROR",
                message: "Invalid feedback body",
                details: { fieldErrors: { note: ["Expected string of ≤280 chars"] } },
            });
        }
        return res.status(201).json({ data: { created: true, action: body.action } });
    });

    app.get("/api/v1/quarantine", requireMobileAuth, requireScope("admin", "mobile:read"), (_req, res) => {
        res.json(loadFixture("quarantine-list"));
    });

    app.post("/api/v1/quarantine/:id/rescue", requireMobileAuth, requireScope("admin", "mobile:rescue"), (req, res) => {
        res.json({
            data: {
                rescued: true,
                post_id: `mock-post-${req.params.id}`,
                feedback_created: true,
            },
        });
    });

    // --- admin path simulator (for scope-mismatch testing) -----------------

    app.all("/api/v1/config", requireMobileAuth, (_req, res) => {
        res.status(403).json({
            error: "FORBIDDEN",
            message: "Required scope: admin",
        });
    });

    // --- 404 fallback ------------------------------------------------------

    app.use((_req: Request, res: Response) => {
        res.status(404).json({
            error: "NOT_FOUND",
            message: "Route not found",
        });
    });

    return {
        app,
        stop: () => {
            if (tickHandle) clearInterval(tickHandle);
        },
    };
}
