// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 4 Module 2 — Audit Log Router (upgraded)
 *
 * GET / — paginated audit log with full filtering:
 *   actor, action (comma-separated), after, before, limit, offset
 *
 * Zod validation on all query params (400 on invalid).
 * metadata returned as parsed JSON object.
 * Response: { entries, total, limit, offset }
 *
 * @module server/routes/audit
 */

import { Router, type Request, type Response } from "express";
import { AuditQuerySchema } from "./validators.js";
import { ApiError } from "../errors.js";
import type { RouteDependencies } from "./types.js";

export function auditRouter(deps: RouteDependencies): Router {
    const router = Router();

    // GET / — paginated audit log with full filtering
    router.get("/", (req: Request, res: Response) => {
        const parsed = AuditQuerySchema.safeParse(req.query);
        if (!parsed.success) {
            throw ApiError.badRequest("Invalid query parameters", parsed.error.flatten());
        }

        const { actor, action, after, before, limit, offset } = parsed.data;

        // Split comma-separated action into array
        const actions = action ? action.split(",").map(a => a.trim()).filter(Boolean) : undefined;

        const entries = deps.db.getAuditLog({ actor, actions, after, before, limit, offset });
        const total = deps.db.getAuditLogCount({ actor, actions, after, before });

        res.json({
            entries,
            total,
            limit,
            offset,
        });
    });

    return router;
}
