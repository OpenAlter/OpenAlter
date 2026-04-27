// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Media Route Tests
 *
 * Covers:
 *   - signed-URL verification (good, bad sig, expired, kind confusion)
 *   - hour-bucketed `exp` stability
 *   - streaming with Content-Type / Cache-Control / ETag
 *   - 304 on matching If-None-Match
 *   - path-safety rejection of invalid post_id
 *   - 404 for unknown post / missing local_path
 */

import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import express from "express";
import { mediaRouter, signMediaUrl, type MediaKind } from "../../../src/server/routes/media.js";

const API_TOKEN = "test-token-media-0xfeed";

let storageDir: string;

function hmacHex(payload: string): string {
    return createHmac("sha256", API_TOKEN).update(payload).digest("hex");
}

function sign(postId: string, index: number, kind: MediaKind, exp: number): string {
    return hmacHex(`${postId}|${index}|${kind}|${exp}`);
}

interface MediaEntry {
    type: "image" | "gif" | "video";
    url: string;
    poster_url?: string;
    local_path?: string;
    local_poster_path?: string;
}

function makeDb(media: MediaEntry[], postId = "tw-100") {
    return {
        getPostDetail: vi.fn().mockImplementation((id: string) => {
            if (id !== postId) return null;
            return { id: postId, media_json: JSON.stringify(media) };
        }),
    };
}

function createApp(db: { getPostDetail: ReturnType<typeof vi.fn> }) {
    const app = express();
    app.use("/api/v1/media", mediaRouter({
        db: db as never,
        apiToken: API_TOKEN,
        storageDir,
    }));
    app.use((_req, res) => res.status(404).json({ error: "NOT_FOUND" }));
    return app;
}

beforeAll(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "media-route-test-"));
    await fs.mkdir(path.join(storageDir, "tw-100"), { recursive: true });
    await fs.writeFile(path.join(storageDir, "tw-100", "0.jpg"), Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0]));
    await fs.writeFile(path.join(storageDir, "tw-100", "1.mp4"), Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]));
    await fs.writeFile(path.join(storageDir, "tw-100", "1.poster.jpg"), Buffer.from([0xFF, 0xD8, 0xFF, 0xE1]));
});

afterAll(async () => {
    await fs.rm(storageDir, { recursive: true, force: true });
});

describe("mediaRouter", () => {
    it("200s with valid signature and sets cache + content-type headers", async () => {
        const db = makeDb([{ type: "image", url: "https://cdn/x.jpg", local_path: "tw-100/0.jpg" }]);
        const app = createApp(db);
        const url = signMediaUrl(API_TOKEN, "tw-100", 0, "media");
        const res = await request(app).get(url);
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("image/jpeg");
        expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
        expect(res.headers["etag"]).toMatch(/^W\/"/);
        expect(res.body).toBeInstanceOf(Buffer);
    });

    it("304s when If-None-Match matches the ETag", async () => {
        const db = makeDb([{ type: "image", url: "https://cdn/x.jpg", local_path: "tw-100/0.jpg" }]);
        const app = createApp(db);
        const url = signMediaUrl(API_TOKEN, "tw-100", 0, "media");
        const first = await request(app).get(url);
        const etag = first.headers["etag"];
        const second = await request(app).get(url).set("If-None-Match", etag);
        expect(second.status).toBe(304);
    });

    it("serves the poster under /poster with kind=poster sig", async () => {
        const db = makeDb([
            { type: "video", url: "https://cdn/v.mp4", local_path: "tw-100/1.mp4", local_poster_path: "tw-100/1.poster.jpg" },
        ]);
        const app = createApp(db);
        const url = signMediaUrl(API_TOKEN, "tw-100", 0, "poster");
        const res = await request(app).get(url);
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("image/jpeg");
    });

    it("401s when the signature is wrong", async () => {
        const db = makeDb([{ type: "image", url: "https://cdn/x.jpg", local_path: "tw-100/0.jpg" }]);
        const app = createApp(db);
        const exp = Math.ceil(Date.now() / 1000 / 3600) * 3600 + 3600;
        const res = await request(app).get(`/api/v1/media/tw-100/0?sig=deadbeef&exp=${exp}`);
        expect(res.status).toBe(401);
    });

    it("401s on expired signature", async () => {
        const db = makeDb([{ type: "image", url: "https://cdn/x.jpg", local_path: "tw-100/0.jpg" }]);
        const app = createApp(db);
        const exp = Math.floor(Date.now() / 1000) - 10;
        const sig = sign("tw-100", 0, "media", exp);
        const res = await request(app).get(`/api/v1/media/tw-100/0?sig=${sig}&exp=${exp}`);
        expect(res.status).toBe(401);
    });

    it("401s when media-kind signature is used on /poster endpoint (kind binding)", async () => {
        const db = makeDb([
            { type: "video", url: "https://cdn/v.mp4", local_path: "tw-100/1.mp4", local_poster_path: "tw-100/1.poster.jpg" },
        ]);
        const app = createApp(db);
        const mediaUrl = signMediaUrl(API_TOKEN, "tw-100", 0, "media");
        const q = mediaUrl.split("?")[1];
        const res = await request(app).get(`/api/v1/media/tw-100/0/poster?${q}`);
        expect(res.status).toBe(401);
    });

    it("signMediaUrl returns byte-identical URLs within the same hour bucket", () => {
        const now = 1_700_000_000;
        const a = signMediaUrl(API_TOKEN, "tw-100", 0, "media", now);
        const b = signMediaUrl(API_TOKEN, "tw-100", 0, "media", now + 1800);
        expect(a).toBe(b);
    });

    it("signMediaUrl rotates at the hour boundary", () => {
        const now = 1_700_000_000;
        const hourLater = now + 3600;
        const a = signMediaUrl(API_TOKEN, "tw-100", 0, "media", now);
        const b = signMediaUrl(API_TOKEN, "tw-100", 0, "media", hourLater);
        expect(a).not.toBe(b);
    });

    it("400s on post_id containing path-traversal chars", async () => {
        const db = makeDb([]);
        const app = createApp(db);
        const exp = Math.ceil(Date.now() / 1000 / 3600) * 3600 + 3600;
        const sig = sign("..", 0, "media", exp);
        const res = await request(app).get(`/api/v1/media/..%2F..%2Fetc/0?sig=${sig}&exp=${exp}`);
        expect(res.status).toBe(400);
    });

    it("404s when the post does not exist", async () => {
        const db = makeDb([], "tw-999");
        const app = createApp(db);
        const url = signMediaUrl(API_TOKEN, "tw-100", 0, "media");
        const res = await request(app).get(url);
        expect(res.status).toBe(404);
    });

    it("404s when local_path is absent on the media entry (remote-only)", async () => {
        const db = makeDb([{ type: "image", url: "https://cdn/x.jpg" }]);
        const app = createApp(db);
        const url = signMediaUrl(API_TOKEN, "tw-100", 0, "media");
        const res = await request(app).get(url);
        expect(res.status).toBe(404);
    });
});
