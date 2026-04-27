// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 3 — Request Logger Middleware
 *
 * Audit logs mutation requests (POST, PATCH, DELETE).
 * GET is excluded (too noisy).
 * Only logs method + path — NO body, NO headers.
 *
 * @module server/request_logger
 */

import type { Request, Response, NextFunction } from "express";
import type { AuditLogger } from "../storage/audit_logger.js";

const MUTATION_METHODS = new Set(["POST", "PATCH", "DELETE"]);

export function requestLogger(audit: AuditLogger) {
    return (req: Request, _res: Response, next: NextFunction): void => {
        if (MUTATION_METHODS.has(req.method)) {
            audit.log("system", "api_request", req.path, {
                method: req.method,
            });
        }
        next();
    };
}
