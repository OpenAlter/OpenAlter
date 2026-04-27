// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 5 — Source Management API
 *
 * CRUD endpoints for source priorities (accounts and lists).
 * - GET /            — list all source priorities (optional filter by platform/type)
 * - POST /           — create or update a source priority
 * - DELETE /:id      — delete a source priority by composite key
 * - POST /list-members — batch upsert list members
 *
 * @module server/routes/sources
 */

import { Router } from "express";
import type { RouteDependencies } from "./types.js";
import {
    SourcePriorityBodySchema,
    SourcePriorityQuerySchema,
    ListMembersBodySchema,
} from "./validators.js";

export function sourcesRouter(deps: RouteDependencies): Router {
    const router = Router();
    const { db, audit: auditLogger } = deps;

    /**
     * GET / — List all source priorities
     * Query params: ?platform=twitter&source_type=account
     */
    router.get("/", (req, res) => {
        try {
            const query = SourcePriorityQuerySchema.parse(req.query);
            const raw = db.getRawDatabase();

            let sql = "SELECT * FROM source_priorities WHERE 1=1";
            const params: string[] = [];

            if (query.platform) {
                sql += " AND platform = ?";
                params.push(query.platform);
            }
            if (query.source_type) {
                sql += " AND source_type = ?";
                params.push(query.source_type);
            }

            sql += " ORDER BY platform, source_type, source_id";

            const rows = raw.prepare(sql).all(...params);
            res.json({ sources: rows, total: rows.length });
        } catch (err) {
            if (err instanceof Error && err.name === "ZodError") {
                res.status(400).json({ error: "Invalid query parameters", details: err });
                return;
            }
            res.status(500).json({ error: "Internal server error" });
        }
    });

    /**
     * POST / — Create or update a source priority
     * Body: { platform, source_type, source_id, priority, boost, name }
     */
    router.post("/", (req, res) => {
        try {
            const body = SourcePriorityBodySchema.parse(req.body);
            const raw = db.getRawDatabase();

            raw.prepare(`
                INSERT INTO source_priorities (platform, source_type, source_id, priority, boost, name)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(platform, source_type, source_id) DO UPDATE SET
                    priority = excluded.priority,
                    boost = excluded.boost,
                    name = excluded.name
            `).run(
                body.platform,
                body.source_type,
                body.source_id.toLowerCase(),
                body.priority,
                body.boost,
                body.name ?? null,
            );

            auditLogger.log("operator", "source_priority_updated", body.source_id, {
                platform: body.platform,
                source_type: body.source_type,
                priority: body.priority,
                boost: body.boost,
            });

            res.status(201).json({ status: "ok", source_id: body.source_id });
        } catch (err) {
            if (err instanceof Error && err.name === "ZodError") {
                res.status(400).json({ error: "Invalid request body", details: err });
                return;
            }
            res.status(500).json({ error: "Internal server error" });
        }
    });

    /**
     * DELETE / — Delete a source priority by composite key
     * Body: { platform, source_type, source_id }
     */
    router.delete("/", (req, res) => {
        try {
            const { platform, source_type, source_id } = req.body;
            if (!platform || !source_type || !source_id) {
                res.status(400).json({ error: "Missing platform, source_type, or source_id" });
                return;
            }

            const raw = db.getRawDatabase();
            const result = raw.prepare(
                "DELETE FROM source_priorities WHERE platform = ? AND source_type = ? AND source_id = ?"
            ).run(platform, source_type, source_id.toLowerCase());

            if (result.changes === 0) {
                res.status(404).json({ error: "Source priority not found" });
                return;
            }

            auditLogger.log("operator", "source_priority_deleted", source_id, {
                platform,
                source_type,
            });

            res.json({ status: "deleted" });
        } catch {
            res.status(500).json({ error: "Internal server error" });
        }
    });

    /**
     * POST /list-members — Batch upsert list members
     * Body: { platform, list_id, members: string[] }
     */
    router.post("/list-members", (req, res) => {
        try {
            const body = ListMembersBodySchema.parse(req.body);
            const raw = db.getRawDatabase();

            const insertStmt = raw.prepare(`
                INSERT INTO list_members (list_id, platform, member_handle)
                VALUES (?, ?, ?)
                ON CONFLICT(list_id, member_handle) DO NOTHING
            `);

            const insertMany = raw.transaction((members: string[]) => {
                for (const member of members) {
                    insertStmt.run(body.list_id, body.platform, member.toLowerCase());
                }
            });

            insertMany(body.members);

            auditLogger.log("operator", "list_members_updated", body.list_id, {
                platform: body.platform,
                member_count: body.members.length,
            });

            res.status(201).json({
                status: "ok",
                list_id: body.list_id,
                members_added: body.members.length,
            });
        } catch (err) {
            if (err instanceof Error && err.name === "ZodError") {
                res.status(400).json({ error: "Invalid request body", details: err });
                return;
            }
            res.status(500).json({ error: "Internal server error" });
        }
    });

    return router;
}
