// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — Server Types
 * @module server/types
 */

import type { ServerConfig, MobileConfig } from "../config/schemas.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { Scheduler } from "../scheduler/index.js";
import type { DatabaseManager } from "../storage/database.js";
import type { Express, Router } from "express";
import type { DeviceRepo } from "./auth/device_repo.js";
import type { TokenCache } from "./auth/token_cache.js";
import type { PairingWindow } from "./pairing_window.js";

/**
 * Dependencies injected into createApp factory.
 * Module 3 uses: config, audit.
 * Module 4+5 routes use: db, scheduler.
 */
export interface AppDependencies {
    /** Server config (port, host, api_token, cors_origins) */
    config: ServerConfig;

    /** Audit logger for mutation request logging */
    audit: AuditLogger;

    /** Database manager — passed to route handlers (Module 4+5) */
    db: DatabaseManager;

    /** Scheduler — passed to scheduler control routes (Module 5) */
    scheduler: Scheduler;

    /**
     * Route registrar — callback that registers Module 4+5 routes.
     * If null/undefined, no routes are mounted (Module 3 standalone testing).
     */
    registerRoutes?: (app: Express) => void;

    /** Path to built dashboard (dashboard/dist). If set, serves static files + SPA fallback. */
    dashboardPath?: string;

    /** Shell 15 M1: Setup status router — registered BEFORE auth (public endpoint). */
    setupStatusRouter?: Router;

    /**
     * Scraper media downloader route — registered BEFORE auth. The HMAC
     * signature in the query string is the credential; bearer auth is bypassed.
     */
    mediaRouter?: Router;

    /** Shell 15: Mobile bridge deps. Absent = mobile disabled. */
    mobile?: {
        config: MobileConfig;
        deviceRepo: DeviceRepo;
        tokenCache: TokenCache;
        pairingWindow: PairingWindow;
    };
}

