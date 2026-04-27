// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { MediaDownloadConfig } from "../config/schemas.js";
import type { BytesBudget } from "./queue.js";
import type { AuditLogger } from "../storage/audit_logger.js";

type Media = NonNullable<NormalizedPost["media"]>[number];

const POST_ID_RE = /^[A-Za-z0-9_-]+$/;

const EXT_BY_CONTENT_TYPE: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "video/mp4": "mp4",
};
const ALLOWED_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "mp4"]);

const FETCH_TIMEOUT_MS = 30_000;
const RETRY_BACKOFFS_MS = [5_000, 15_000];

export interface DownloadDeps {
    readonly audit: AuditLogger;
    readonly budget: BytesBudget;
    readonly storageDir: string;
    readonly cfg: MediaDownloadConfig;
}

export async function downloadPostMedia(post: NormalizedPost, deps: DownloadDeps): Promise<NormalizedPost> {
    if (!post.media || post.media.length === 0) return post;
    if (!POST_ID_RE.test(post.id)) {
        deps.audit.log("system", "media_download_rejected", post.id, { reason: "post_id_unsafe" });
        return post;
    }

    const wantedTypes = new Set(deps.cfg.types);
    const postDir = path.join(deps.storageDir, post.id);
    await fs.mkdir(postDir, { recursive: true });

    const updated: Media[] = [];
    const writtenFiles: string[] = [];

    const perPostSem = new Semaphore(deps.cfg.per_post_concurrency);
    const tasks = post.media.map((m, i) => perPostSem.run(() => downloadOne(m, i)));
    const results = await Promise.all(tasks);

    for (const r of results) {
        updated.push(r.entry);
        writtenFiles.push(...r.files);
    }

    return { ...post, media: updated };

    async function downloadOne(m: Media, i: number): Promise<{ entry: Media; files: string[] }> {
        const files: string[] = [];
        if (!wantedTypes.has(m.type as "image" | "gif" | "video")) return { entry: m, files };

        let next: Media = m;

        const primary = await tryDownload(m.url, i, "primary");
        if (primary) {
            files.push(primary.absPath);
            next = { ...next, local_path: path.posix.join(post.id, primary.relName) };
        }

        if (m.poster_url) {
            const poster = await tryDownload(m.poster_url, i, "poster");
            if (poster) {
                files.push(poster.absPath);
                next = { ...next, local_poster_path: path.posix.join(post.id, poster.relName) };
            }
        }

        return { entry: next, files };
    }

    async function tryDownload(url: string, index: number, kind: "primary" | "poster"): Promise<{ absPath: string; relName: string } | null> {
        for (let attempt = 0; attempt <= deps.cfg.retries; attempt++) {
            try {
                const result = await fetchToTmp(url, index, kind, deps);
                if (result === null) return null;
                await fs.rename(result.tmpPath, result.finalPath);
                return { absPath: result.finalPath, relName: result.relName };
            } catch (err) {
                const retryable = isRetryable(err);
                if (!retryable || attempt === deps.cfg.retries) {
                    deps.audit.log("system", "media_download_failed", post.id, {
                        url, kind, attempt, error: String((err as Error)?.message ?? err),
                    });
                    return null;
                }
                await sleep(RETRY_BACKOFFS_MS[Math.min(attempt, RETRY_BACKOFFS_MS.length - 1)]);
            }
        }
        return null;
    }

    async function fetchToTmp(url: string, index: number, kind: "primary" | "poster", d: DownloadDeps): Promise<{ tmpPath: string; finalPath: string; relName: string } | null> {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
        let res: Response;
        try {
            res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
        } finally {
            clearTimeout(timer);
        }
        if (!res.ok) {
            const err = new Error(`HTTP ${res.status}`) as Error & { status?: number };
            err.status = res.status;
            throw err;
        }

        const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        const ext = inferExt(contentType, url);
        if (!ext || !ALLOWED_EXTS.has(ext)) {
            d.audit.log("system", "media_download_rejected", post.id, { reason: "content_type", url, contentType });
            // Drain the body so the connection can be reused.
            try { await res.arrayBuffer(); } catch { /* ignore */ }
            return null;
        }

        const contentLengthRaw = res.headers.get("content-length");
        const contentLength = contentLengthRaw ? Number(contentLengthRaw) : null;
        if (contentLength !== null && Number.isFinite(contentLength)) {
            if (contentLength > d.cfg.max_bytes_per_file) {
                d.audit.log("system", "media_download_rejected", post.id, { reason: "size_cap_header", url, bytes: contentLength });
                try { await res.arrayBuffer(); } catch { /* ignore */ }
                return null;
            }
            if (!d.budget.tryReserve(contentLength)) {
                d.audit.log("system", "media_download_skipped_budget", post.id, { url, bytes: contentLength });
                try { await res.arrayBuffer(); } catch { /* ignore */ }
                return null;
            }
        }

        const relName = kind === "poster" ? `${index}.poster.jpg` : `${index}.${ext}`;
        const finalPath = path.join(postDir, relName);
        const tmpPath = `${finalPath}.tmp`;

        const fh = await fs.open(tmpPath, "w");
        let written = 0;
        let reservedForStream = contentLength !== null ? contentLength : 0;
        try {
            if (!res.body) throw new Error("no response body");
            for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
                const chunkLen = chunk.byteLength;
                written += chunkLen;
                if (written > d.cfg.max_bytes_per_file) {
                    throw new Error("size_cap_stream");
                }
                if (contentLength === null) {
                    if (!d.budget.tryReserve(chunkLen)) {
                        throw new Error("budget_exceeded_stream");
                    }
                    reservedForStream += chunkLen;
                }
                await fh.write(chunk);
            }
            await fh.sync();
        } catch (err) {
            // Release reserved bytes and delete tmp.
            if (reservedForStream > 0) d.budget.release(reservedForStream);
            try { await fh.close(); } catch { /* ignore */ }
            try { await fs.unlink(tmpPath); } catch { /* ignore */ }
            throw err;
        }
        await fh.close();

        // Adjust budget: if Content-Length was provided but actual bytes differed, settle.
        if (contentLength !== null && written !== contentLength) {
            const delta = written - contentLength;
            if (delta > 0) {
                if (!d.budget.tryReserve(delta)) {
                    // Over-budget after the fact — clean up and fail.
                    d.budget.release(contentLength);
                    try { await fs.unlink(tmpPath); } catch { /* ignore */ }
                    throw new Error("budget_exceeded_post_write");
                }
            } else {
                d.budget.release(-delta);
            }
        }

        return { tmpPath, finalPath, relName };
    }
}

function inferExt(contentType: string, url: string): string | null {
    if (contentType && EXT_BY_CONTENT_TYPE[contentType]) return EXT_BY_CONTENT_TYPE[contentType]!;
    // A recognized-but-disallowed content-type (e.g. text/html) MUST reject
    // outright — falling back to the URL suffix would let a malicious host
    // serve HTML under a `.jpg` URL. Only fall back when the server sent no
    // content-type or a generic octet-stream.
    if (contentType && contentType !== "application/octet-stream") return null;
    const bare = url.split("?")[0] ?? "";
    const dot = bare.lastIndexOf(".");
    if (dot < 0) return null;
    const candidate = bare.slice(dot + 1).toLowerCase();
    if (candidate === "jpeg") return "jpg";
    return ALLOWED_EXTS.has(candidate) ? candidate : null;
}

function isRetryable(err: unknown): boolean {
    if (!err) return false;
    const e = err as Error & { status?: number; name?: string };
    if (typeof e.status === "number") return e.status >= 500 && e.status < 600;
    // AbortError (timeout) + network-level errors (TypeError from fetch) → retry.
    if (e.name === "AbortError") return true;
    if (e.name === "TypeError") return true;
    return false;
}

function sleep(ms: number): Promise<void> {
    return new Promise((res) => setTimeout(res, ms));
}

class Semaphore {
    private available: number;
    private readonly waiters: Array<() => void> = [];
    constructor(permits: number) { this.available = permits; }
    async run<T>(fn: () => Promise<T>): Promise<T> {
        await this.acquire();
        try { return await fn(); } finally { this.release(); }
    }
    private async acquire(): Promise<void> {
        if (this.available > 0) { this.available--; return; }
        await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    private release(): void {
        const next = this.waiters.shift();
        if (next) next(); else this.available++;
    }
}
