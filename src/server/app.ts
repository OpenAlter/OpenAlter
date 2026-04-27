// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — Express App Factory
 *
 * Creates configured Express instance with middleware stack:
 * helmet → cors → json → /health → /setup → auth → requestLogger → rateLimiters → routes → 404 → errorHandler
 *
 * @module server/app
 */

import path from "node:path";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { RateLimiterMemory } from "rate-limiter-flexible";
import { authMiddleware } from "./auth.js";
import { requestLogger } from "./request_logger.js";
import { errorHandler } from "./errors.js";
import type { AppDependencies } from "./types.js";

/**
 * Shutdown flag read by /health so restart pollers can observe the
 * fail-then-success transition. Flipped by the config router's POST /restart
 * handler before `process.kill(SIGTERM)`, and by the SIGTERM handler in main.
 * Module-level state so the value is shared by every createApp() instance in
 * the same process (there's always one).
 */
let isShuttingDown = false;

export function setShuttingDown(v: boolean): void {
    isShuttingDown = v;
}

export function getShuttingDown(): boolean {
    return isShuttingDown;
}

export function createApp(deps: AppDependencies): Express {
    const app = express();

    // Trust proxy — required for X-Forwarded-For IP detection (Docker, reverse proxy)
    app.set("trust proxy", 1);

    // 1. Security headers
    app.use(helmet());

    // 2. CORS
    const corsOptions: cors.CorsOptions = {
        origin: deps.config.cors_origins.length > 0 ? deps.config.cors_origins : false,
        methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
        maxAge: 86400,
    };
    app.use(cors(corsOptions));

    // 3. Body parsing (1MB limit)
    app.use(express.json({ limit: "1mb" }));

    // 4. Health endpoint (BEFORE auth + rate limiters — must be public and always available)
    app.get("/health", (_req: Request, res: Response) => {
        if (isShuttingDown) {
            res.status(503).json({
                status: "shutting_down",
                version: process.env.npm_package_version ?? "unknown",
                uptime: Math.floor(process.uptime()),
                timestamp: new Date().toISOString(),
            });
            return;
        }
        res.json({
            status: "ok",
            version: process.env.npm_package_version ?? "unknown",
            uptime: Math.floor(process.uptime()),
            timestamp: new Date().toISOString(),
        });
    });

    // 4b. Setup status (BEFORE auth — public endpoint for Getting Started)
    if (deps.setupStatusRouter) {
        app.use("/api/v1/setup", deps.setupStatusRouter);
    }

    // 4c. Scraper media files (BEFORE auth — HMAC signature in query string
    // is the credential; bearer auth is bypassed). Signed URLs are embedded
    // in feed responses so `<img src>` / `<video src>` work from the dashboard
    // without attaching the Bearer header.
    if (deps.mediaRouter) {
        app.use("/api/v1/media", deps.mediaRouter);
    }

    // 5. Auth middleware (after health + setup, before routes).
    // Shell 15: when mobile bridge is enabled, the middleware also accepts
    // per-device mobile tokens (bcrypt + in-process cache).
    app.use(
        deps.mobile
            ? authMiddleware({
                  expectedToken: deps.config.api_token,
                  audit: deps.audit,
                  mobile: { deviceRepo: deps.mobile.deviceRepo, tokenCache: deps.mobile.tokenCache },
              })
            : authMiddleware(deps.config.api_token, deps.audit),
    );

    // 5b. Shell 15: per-device token-bucket limiter for mobile paths.
    // Keyed on deviceId (falls back to socket address before auth resolves).
    // Solves the shared-NAT problem — all Tailscale peers otherwise share one
    // source IP and would collide on the admin apiLimiter.
    if (deps.mobile) {
        const mobileBucket = new RateLimiterMemory({
            points: deps.mobile.config.rate_limit.bucket_capacity,
            duration: 60,
            // rate-limiter-flexible "refill" == points restored per duration;
            // we want the configured refill_per_min rate, so scale duration.
        });
        const mobilePathRE = /^\/api\/v1\/(mobile|feed|quarantine|pair)/;
        app.use(async (req: Request, res: Response, next: NextFunction) => {
            if (!mobilePathRE.test(req.path)) return next();
            const key = req.auth?.kind === "mobile"
                ? `dev:${req.auth.deviceId}`
                : `ip:${req.socket.remoteAddress ?? "unknown"}`;
            try {
                // Consume refill_per_min / bucket_capacity = fractional cost
                // per request so the steady-state rate equals refill_per_min.
                const cost = Math.max(1, Math.round(
                    deps.mobile!.config.rate_limit.bucket_capacity
                        / deps.mobile!.config.rate_limit.refill_per_min,
                ));
                await mobileBucket.consume(key, cost);
                next();
            } catch {
                res.status(429).json({
                    error: "TOO_MANY_REQUESTS",
                    message: "Mobile rate limit exceeded",
                });
            }
        });
    }

    // 6. Mutation audit logging (after auth)
    app.use(requestLogger(deps.audit));

    // 6b. Rate limiting (Shell 15 M4 — after auth, before routes)
    // /health and /api/v1/setup/status are registered before this → unaffected.
    // Dashboard polls several hooks (feed/scraper/outbound/setup) at 5–60s
    // intervals — a single open tab easily exceeds 300 req/15min. App is
    // local-only by default, so the limiter is here as a misconfiguration
    // guard, not a DoS shield.
    const apiLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,  // 15 minutes
        limit: 2000,                // requests per window per IP
        standardHeaders: true,      // Return RateLimit-* headers (draft-6)
        legacyHeaders: false,       // Disable X-RateLimit-* headers
        message: { error: "Too many requests, please try again later." },
    });

    const credentialLimiter = rateLimit({
        windowMs: 60 * 1000,        // 1 minute
        limit: 10,                   // stricter for auth-sensitive endpoints
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: "Too many authentication attempts." },
    });

    // Stricter limiter first (more specific path match)
    app.use("/api/v1/credentials/", credentialLimiter);
    // General limiter for all /api/v1/ endpoints
    app.use("/api/v1/", apiLimiter);

    // 7. Routes (injected by Module 6 Entry Point)
    if (deps.registerRoutes) {
        deps.registerRoutes(app);
    }

    // 8. Dashboard static serving + SPA fallback (Module 9)
    if (deps.dashboardPath) {
        app.use(express.static(deps.dashboardPath));

        // SPA fallback — serve index.html for non-API GET requests
        app.use((req: Request, res: Response, next) => {
            if (req.method !== "GET" || req.path.startsWith("/api") || req.path === "/health") {
                return next();
            }
            res.sendFile(path.join(deps.dashboardPath!, "index.html"));
        });
    }

    // 9. 404 handler (after all routes + static)
    app.use((req: Request, res: Response) => {
        res.status(404).json({
            error: "NOT_FOUND",
            message: `Route ${req.method} ${req.path} not found`,
        });
    });

    // 10. Error handler (MUST be last, MUST have 4 params)
    app.use(errorHandler);

    return app;
}

