// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 5 — Source Management API Tests
 *
 * Tests for CRUD endpoints at /api/v1/sources.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseManager } from "../../../src/storage/database.js";
import { sourcesRouter } from "../../../src/server/routes/sources.js";
import type { RouteDependencies } from "../../../src/server/routes/types.js";

function makeTmpDir(): string {
    const dir = join(tmpdir(), `shell6-sources-api-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

describe("Module 5 — Source Management API", () => {
    let db: DatabaseManager;
    let testDir: string;
    let app: express.Express;

    beforeEach(() => {
        testDir = makeTmpDir();
        db = new DatabaseManager(join(testDir, "test.db"));
        db.initialize();

        const deps: RouteDependencies = {
            db,
            audit: { log: vi.fn() } as any,
        };

        app = express();
        app.use(express.json());
        app.use("/api/v1/sources", sourcesRouter(deps));
    });

    afterEach(() => {
        try { db.close(); } catch { /* already closed */ }
        rmSync(testDir, { recursive: true, force: true });
    });

    // ── POST / — Create source priority ──

    it("#1: POST / creates a source priority", async () => {
        const res = await request(app)
            .post("/api/v1/sources")
            .send({
                platform: "twitter",
                source_type: "account",
                source_id: "vip_user",
                priority: "high",
                boost: 0.2,
                name: "VIP User",
            });

        expect(res.status).toBe(201);
        expect(res.body.status).toBe("ok");

        // Verify in DB
        const row = db.getRawDatabase().prepare(
            "SELECT * FROM source_priorities WHERE source_id = ?"
        ).get("vip_user") as any;
        expect(row.priority).toBe("high");
        expect(row.boost).toBe(0.2);
    });

    it("#2: POST / upserts existing source priority", async () => {
        // Insert first
        await request(app)
            .post("/api/v1/sources")
            .send({
                platform: "twitter",
                source_type: "account",
                source_id: "user1",
                priority: "medium",
                boost: 0.0,
            });

        // Update
        const res = await request(app)
            .post("/api/v1/sources")
            .send({
                platform: "twitter",
                source_type: "account",
                source_id: "user1",
                priority: "high",
                boost: 0.3,
            });

        expect(res.status).toBe(201);

        const rows = db.getRawDatabase().prepare(
            "SELECT * FROM source_priorities WHERE source_id = 'user1'"
        ).all();
        expect(rows.length).toBe(1);
        expect((rows[0] as any).boost).toBe(0.3);
    });

    it("#3: POST / rejects invalid body", async () => {
        const res = await request(app)
            .post("/api/v1/sources")
            .send({ platform: "twitter" }); // missing required fields

        expect(res.status).toBe(400);
    });

    // ── GET / — List source priorities ──

    it("#4: GET / returns all source priorities", async () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "account", "user1", "high", 0.1);
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "list", "list1", "medium", 0.0);

        const res = await request(app).get("/api/v1/sources");

        expect(res.status).toBe(200);
        expect(res.body.sources.length).toBe(2);
        expect(res.body.total).toBe(2);
    });

    it("#5: GET / filters by platform", async () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "account", "user1", "high", 0.1);
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("bluesky", "account", "user2", "high", 0.1);

        const res = await request(app).get("/api/v1/sources?platform=twitter");

        expect(res.status).toBe(200);
        expect(res.body.sources.length).toBe(1);
        expect(res.body.sources[0].platform).toBe("twitter");
    });

    // ── DELETE / — Delete source priority ──

    it("#6: DELETE / removes a source priority", async () => {
        const raw = db.getRawDatabase();
        raw.prepare(
            "INSERT INTO source_priorities (platform, source_type, source_id, priority, boost) VALUES (?, ?, ?, ?, ?)"
        ).run("twitter", "account", "to_delete", "high", 0.1);

        const res = await request(app)
            .delete("/api/v1/sources")
            .send({ platform: "twitter", source_type: "account", source_id: "to_delete" });

        expect(res.status).toBe(200);
        expect(res.body.status).toBe("deleted");

        const row = raw.prepare(
            "SELECT * FROM source_priorities WHERE source_id = 'to_delete'"
        ).get();
        expect(row).toBeUndefined();
    });

    it("#7: DELETE / returns 404 for non-existent source", async () => {
        const res = await request(app)
            .delete("/api/v1/sources")
            .send({ platform: "twitter", source_type: "account", source_id: "nonexistent" });

        expect(res.status).toBe(404);
    });

    // ── POST /list-members — Batch upsert list members ──

    it("#8: POST /list-members adds members to a list", async () => {
        const res = await request(app)
            .post("/api/v1/sources/list-members")
            .send({
                platform: "twitter",
                list_id: "tech-leaders",
                members: ["user1", "user2", "user3"],
            });

        expect(res.status).toBe(201);
        expect(res.body.members_added).toBe(3);

        const rows = db.getRawDatabase().prepare(
            "SELECT * FROM list_members WHERE list_id = 'tech-leaders'"
        ).all();
        expect(rows.length).toBe(3);
    });
});
