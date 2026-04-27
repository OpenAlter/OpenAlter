// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Media Route — signed-URL-auth'd static file serving for downloaded post media.
 *
 * Mounted BEFORE the bearer auth middleware: the HMAC signature in the query
 * string IS the credential. Bearer-authed clients never hit this path.
 *
 * Routes:
 *   GET /api/v1/media/:post_id/:index         — image/gif/video file
 *   GET /api/v1/media/:post_id/:index/poster  — video poster JPEG
 *
 * Both require `?sig=<hex>&exp=<unix_ts>` where
 *   sig = HMAC_SHA256(api_token, post_id + "|" + index + "|" + kind + "|" + exp)
 *   kind = "media" for the file route, "poster" for the poster route
 *
 * `exp` is bucketed to the next whole hour by `signMediaUrl` so repeated
 * signing calls within the same hour produce byte-identical URLs — browsers
 * then cache under `Cache-Control: immutable`.
 *
 * @module server/routes/media
 */

import { Router, type Request, type Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { DatabaseManager } from "../../storage/database.js";
import type { NormalizedMedia } from "../../schemas/normalized_post.js";

export type MediaKind = "media" | "poster";

const POST_ID_RE = /^[A-Za-z0-9_-]+$/;

const EXT_MIME: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
};

export interface MediaRouteDeps {
    db: DatabaseManager;
    apiToken: string;
    storageDir: string;
}

function sigPayload(postId: string, index: number, kind: MediaKind, exp: number): string {
    return `${postId}|${index}|${kind}|${exp}`;
}

function hmacHex(apiToken: string, payload: string): string {
    return createHmac("sha256", apiToken).update(payload).digest("hex");
}

/**
 * Compute `exp` bucketed to the next whole hour boundary.
 * All calls within the same hour produce the same value, so the signed URL
 * is stable — required for browser caching under `immutable`.
 */
function bucketedExp(nowSeconds: number): number {
    return Math.ceil(nowSeconds / 3600) * 3600 + 3600;
}

/**
 * Build a signed URL for a media file or video poster. Exported so the feed
 * route can emit `local_url` / `local_poster_url` in its JSON payloads.
 */
export function signMediaUrl(
    apiToken: string,
    postId: string,
    index: number,
    kind: MediaKind,
    nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
    const exp = bucketedExp(nowSeconds);
    const sig = hmacHex(apiToken, sigPayload(postId, index, kind, exp));
    const suffix = kind === "poster" ? "/poster" : "";
    return `/api/v1/media/${encodeURIComponent(postId)}/${index}${suffix}?sig=${sig}&exp=${exp}`;
}

function verifySig(
    apiToken: string,
    postId: string,
    index: number,
    kind: MediaKind,
    sig: string,
    exp: number,
    nowSeconds: number,
): boolean {
    if (!Number.isFinite(exp) || exp <= nowSeconds) return false;
    if (!/^[0-9a-f]+$/i.test(sig)) return false;
    const expected = hmacHex(apiToken, sigPayload(postId, index, kind, exp));
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(sig, "hex");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

function parseMediaJson(raw: string | null): NormalizedMedia[] | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as NormalizedMedia[]) : null;
    } catch {
        return null;
    }
}

function extOf(p: string): string {
    return path.extname(p).toLowerCase();
}

/**
 * Resolve a (storageDir, relativePath) to an absolute path and assert that the
 * result stays within storageDir. Defense-in-depth against path traversal; the
 * caller already validates post_id against a strict whitelist.
 */
function safeResolve(storageDir: string, rel: string): string | null {
    const absStorage = path.resolve(storageDir);
    const abs = path.resolve(absStorage, rel);
    const prefix = absStorage.endsWith(path.sep) ? absStorage : absStorage + path.sep;
    if (abs !== absStorage && !abs.startsWith(prefix)) return null;
    return abs;
}

async function streamFile(
    req: Request,
    res: Response,
    absPath: string,
): Promise<void> {
    let stat: fs.Stats;
    try {
        stat = await fsp.stat(absPath);
    } catch {
        res.status(404).json({ error: "NOT_FOUND", message: "Media file not found" });
        return;
    }
    if (!stat.isFile()) {
        res.status(404).json({ error: "NOT_FOUND", message: "Media file not found" });
        return;
    }

    const mime = EXT_MIME[extOf(absPath)] ?? "application/octet-stream";
    const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;

    if (req.headers["if-none-match"] === etag) {
        res.status(304).end();
        return;
    }

    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("ETag", etag);

    const stream = fs.createReadStream(absPath);
    stream.on("error", () => {
        if (!res.headersSent) {
            res.status(500).json({ error: "READ_ERROR", message: "Failed to read media" });
        } else {
            res.destroy();
        }
    });
    stream.pipe(res);
}

function handleRequest(deps: MediaRouteDeps, kind: MediaKind) {
    return async (req: Request, res: Response): Promise<void> => {
        const postId = req.params.post_id as string;
        const indexStr = req.params.index as string;

        if (!POST_ID_RE.test(postId)) {
            res.status(400).json({ error: "BAD_REQUEST", message: "Invalid post_id" });
            return;
        }
        const index = Number(indexStr);
        if (!Number.isInteger(index) || index < 0 || index > 19) {
            res.status(400).json({ error: "BAD_REQUEST", message: "Invalid index" });
            return;
        }

        const sig = String(req.query.sig ?? "");
        const exp = Number(req.query.exp ?? 0);
        const now = Math.floor(Date.now() / 1000);
        if (!verifySig(deps.apiToken, postId, index, kind, sig, exp, now)) {
            res.status(401).json({ error: "UNAUTHORIZED", message: "Invalid or expired signature" });
            return;
        }

        const row = deps.db.getPostDetail(postId);
        if (!row) {
            res.status(404).json({ error: "NOT_FOUND", message: "Post not found" });
            return;
        }
        const media = parseMediaJson(row.media_json as string | null);
        const entry = media?.[index];
        if (!entry) {
            res.status(404).json({ error: "NOT_FOUND", message: "Media entry not found" });
            return;
        }

        const rel = kind === "poster" ? entry.local_poster_path : entry.local_path;
        if (!rel) {
            res.status(404).json({ error: "NOT_FOUND", message: "Local media not available" });
            return;
        }

        const abs = safeResolve(deps.storageDir, rel);
        if (!abs) {
            res.status(400).json({ error: "BAD_REQUEST", message: "Invalid media path" });
            return;
        }

        await streamFile(req, res, abs);
    };
}

export function mediaRouter(deps: MediaRouteDeps): Router {
    const router = Router();
    router.get("/:post_id/:index/poster", handleRequest(deps, "poster"));
    router.get("/:post_id/:index", handleRequest(deps, "media"));
    return router;
}
