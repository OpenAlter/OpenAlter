// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 4+5 — Route Registration
 * @module server/routes
 */

import type { Express } from "express";
import { RateLimiterMemory } from "rate-limiter-flexible";
import { feedRouter } from "./feed.js";
import { quarantineRouter } from "./quarantine.js";
import { systemRouter } from "./system.js";
import { schedulerRouter } from "./scheduler_routes.js";
import { auditRouter } from "./audit.js";
import { operatorFeedbackRouter } from "./operator_feedback.js";
import { sourcesRouter } from "./sources.js";
import { integrityRouter } from "./integrity.js";
import { valuesRouter } from "./values.js";
import { outboundRouter } from "./outbound.js";
import { credentialsRouter } from "./credentials.js";
import { scraperStatusRouter } from "./scraper_status.js";
import { mobileMetaRouter } from "./mobile_meta.js";
import { mobileDevicesRouter } from "./mobile_devices.js";
import { pairingWindowRouter } from "./pairing_window.js";
import { mobilePairRouter } from "./mobile_pair.js";
import { configRouter } from "./config.js";
import { interestsRouter } from "./interests.js";
import { filtersRouter } from "./filters.js";
import { onboardingRouter, type OnboardingRouteDeps } from "./onboarding.js";
import { requireScope } from "../auth/scope_middleware.js";
import { createMobileIpGuard } from "../auth/ip_guard.js";
import type { RouteDependencies } from "./types.js";

/** Register all API routes (Module 4 + Module 5 + Shell 15 mobile). */
export function registerAllRoutes(
    app: Express,
    deps: RouteDependencies,
    onboardingDeps?: OnboardingRouteDeps,
): void {
    // Mobile bridge is opt-in. When enabled, feed/quarantine routers accept
    // mobile tokens on specific verbs (see requireScope calls inside the
    // routers). When disabled, admin-only across the board.
    const mobileEnabled = Boolean(deps.mobile);

    if (mobileEnabled) {
        const ipGuard = createMobileIpGuard(deps.audit);
        // Mobile paths must come from loopback or Tailscale CGNAT (belt-and-
        // suspenders: Tailscale ACLs are the primary control; this guard
        // catches ACL misconfigs without exposing paths to the public
        // internet).
        app.use("/api/v1/mobile", ipGuard);
        app.use("/api/v1/pair", ipGuard);
        app.use("/api/v1/feed", ipGuard);
        app.use("/api/v1/quarantine", ipGuard);
    }

    app.use(
        "/api/v1/feed",
        requireScope("admin", "mobile:read", "mobile:feedback"),
        feedRouter(deps),
    );
    app.use(
        "/api/v1/quarantine",
        requireScope("admin", "mobile:read", "mobile:rescue"),
        quarantineRouter(deps),
    );

    app.use("/api/v1/system", requireScope("admin"), systemRouter(deps));
    app.use("/api/v1/scheduler", requireScope("admin"), schedulerRouter(deps));
    app.use("/api/v1/audit", requireScope("admin"), auditRouter(deps));
    app.use("/api/v1/feedback", requireScope("admin"), operatorFeedbackRouter(deps));
    app.use("/api/v1/sources", requireScope("admin"), sourcesRouter(deps));
    app.use("/api/v1/integrity", requireScope("admin"), integrityRouter(deps));
    app.use("/api/v1/values", requireScope("admin"), valuesRouter(deps));
    app.use("/api/v1/outbound", requireScope("admin"), outboundRouter(deps));
    app.use("/api/v1/credentials", requireScope("admin"), credentialsRouter(deps));
    app.use("/api/v1/scraper", requireScope("admin"), scraperStatusRouter(deps));

    // Shell 16: dashboard config editor. Only mounted when the config manager
    // is threaded through (main.ts wires it; test harnesses that don't need
    // config endpoints can simply omit it).
    if (deps.configManager) {
        app.use("/api/v1/config", requireScope("admin"), configRouter(deps));
        // Shell 16: filter editor — interests CRUD + dry-run preview. Both are
        // admin-only. The dry-run endpoint 503s if deps.ollama is absent
        // (see filtersRouter). Interests CRUD works without Ollama.
        app.use("/api/v1/filters/interests", requireScope("admin"), interestsRouter(deps));
        app.use("/api/v1/filters", requireScope("admin"), filtersRouter(deps));

        // Shell 17: onboarding wizard routes. Requires both the config
        // manager (for YAML writes) and the archetype loader (supplied by
        // main.ts at startup). Test harnesses that don't care about
        // onboarding simply omit onboardingDeps.
        if (onboardingDeps) {
            app.use(
                "/api/v1/onboarding",
                requireScope("admin"),
                onboardingRouter(deps, onboardingDeps),
            );
        }
    }

    if (mobileEnabled) {
        // Admin-only management surface.
        app.use(
            "/api/v1/mobile/pairing-window",
            requireScope("admin"),
            pairingWindowRouter(deps),
        );
        app.use(
            "/api/v1/mobile/devices",
            requireScope("admin"),
            mobileDevicesRouter(deps),
        );
        // Meta endpoints (/ping, /feed_version) accept mobile:read.
        app.use("/api/v1/mobile", mobileMetaRouter(deps));

        // /api/v1/pair is unauthenticated (the only such /api route). It is
        // protected by: (1) mobileIpGuard above, (2) per-IP rate limiter
        // below, (3) pairingWindow.isActive() check in the handler — outside
        // a window it returns 404.
        const pairLimiter = new RateLimiterMemory({
            points: 5,
            duration: deps.mobile!.config.pair_window_minutes * 60,
        });
        app.use("/api/v1/pair", async (req, res, next) => {
            try {
                await pairLimiter.consume(req.socket.remoteAddress ?? "unknown");
                next();
            } catch {
                res.status(429).json({
                    error: "TOO_MANY_REQUESTS",
                    message: "Too many pair attempts from this IP",
                });
            }
        });
        app.use("/api/v1/pair", mobilePairRouter(deps));
    }
}

export { feedRouter } from "./feed.js";
export { quarantineRouter } from "./quarantine.js";
export { systemRouter } from "./system.js";
export { schedulerRouter } from "./scheduler_routes.js";
export { auditRouter } from "./audit.js";
export { operatorFeedbackRouter } from "./operator_feedback.js";
export { sourcesRouter } from "./sources.js";
export { integrityRouter } from "./integrity.js";
export { valuesRouter } from "./values.js";
export { outboundRouter } from "./outbound.js";
export { credentialsRouter } from "./credentials.js";
export { scraperStatusRouter } from "./scraper_status.js";
export { setCachedValuesStatus } from "./values.js";
export type { RouteDependencies, FeedPost, PostDetail, PaginatedResponse } from "./types.js";
export {
    FeedQuerySchema,
    QuarantineQuerySchema,
    FeedbackBodySchema,
    AuditQuerySchema,
    OperatorFeedbackBodySchema,
    SourcePriorityBodySchema,
    SourcePriorityQuerySchema,
    ListMembersBodySchema,
} from "./validators.js";
