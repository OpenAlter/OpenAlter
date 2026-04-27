// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Queue unit tests — bounded enqueue, persistent budget seeding, and the
 * post-delete race where the DB update affects 0 rows and the queue must
 * roll back the files it just wrote.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MediaDownloadQueue } from "../../src/media/queue.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { MediaDownloadConfig } from "../../src/config/schemas.js";

const realFetch = global.fetch;

const BASE_CFG: MediaDownloadConfig = {
    mode: "all",
    types: ["image", "gif", "video"],
    max_bytes_per_file: 10 * 1024 * 1024,
    max_total_bytes: 100 * 1024 * 1024,
    max_queue_size: 100,
    queue_concurrency: 2,
    per_post_concurrency: 1,
    retries: 0,
    storage_dir: "",
};

function post(id: string, media: NormalizedPost["media"] = []): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "@a", displayName: "a" },
        content: { text: "t" },
        media,
        timestamps: { created: "2026-04-21T00:00:00Z", scraped: "2026-04-21T00:00:00Z" },
        raw_url: `https://twitter.com/a/status/${id}`,
    };
}

function imageResponse(bytes = 128): Response {
    const body = new Uint8Array(bytes).fill(0xAB);
    const stream = new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(body); c.close(); },
    });
    return new Response(stream, {
        status: 200,
        headers: { "content-type": "image/jpeg", "content-length": String(bytes) },
    });
}

let storageDir: string;

beforeEach(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "queue-test-"));
});

afterEach(async () => {
    global.fetch = realFetch;
    await fs.rm(storageDir, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe("MediaDownloadQueue", () => {
    it("drops over-cap enqueues and increments overflow counter", async () => {
        const audit = { log: vi.fn() };
        const db = { updatePostMedia: vi.fn().mockReturnValue(1) };
        // Block fetch so in-flight never completes during the test.
        global.fetch = vi.fn().mockImplementation(() => new Promise(() => {})) as unknown as typeof fetch;

        const q = new MediaDownloadQueue({
            audit: audit as never,
            db: db as never,
            cfg: { ...BASE_CFG, max_queue_size: 3, queue_concurrency: 1, storage_dir: storageDir },
        });
        await q.whenReady();

        for (let i = 0; i < 10; i++) {
            q.enqueue(post(`tw-${i}`, [{ type: "image", url: "https://cdn/x.jpg" }]));
        }

        const metrics = q.getMetrics();
        expect(metrics.enqueued).toBe(3);
        expect(metrics.queueOverflow).toBe(7);

        // Drain shutdown — in-flight never finishes, so deadline kicks us out.
        await q.shutdown(50);
    });

    it("seeds BytesBudget from existing on-disk files", async () => {
        await fs.mkdir(path.join(storageDir, "tw-old"), { recursive: true });
        await fs.writeFile(path.join(storageDir, "tw-old", "0.jpg"), Buffer.alloc(8 * 1024 * 1024));

        const audit = { log: vi.fn() };
        const db = { updatePostMedia: vi.fn().mockReturnValue(1) };
        const tenMb = 10 * 1024 * 1024;
        // Try to download a 5 MB file with an 8 MB pre-existing quota usage
        // and 10 MB total cap — the reservation for the new download should
        // fail (only 2 MB free).
        global.fetch = vi.fn().mockResolvedValue(imageResponse(5 * 1024 * 1024)) as unknown as typeof fetch;

        const q = new MediaDownloadQueue({
            audit: audit as never,
            db: db as never,
            cfg: { ...BASE_CFG, max_total_bytes: tenMb, max_bytes_per_file: tenMb, storage_dir: storageDir },
        });
        await q.whenReady();
        q.enqueue(post("tw-new", [{ type: "image", url: "https://cdn/x.jpg" }]));

        await q.shutdown(2000);

        // Budget reservation failed, so the file was never written and the
        // entry has no local_path. DB is still updated with the unchanged
        // media entry (idempotent no-op), but the audit log confirms skip.
        const savedMedia = db.updatePostMedia.mock.calls[0]?.[1] as Array<{ local_path?: string }>;
        expect(savedMedia?.[0]?.local_path).toBeUndefined();
        expect(audit.log).toHaveBeenCalledWith(
            "system", "media_download_skipped_budget", "tw-new", expect.anything(),
        );
    });

    it("cleans up the per-post dir when the post was deleted mid-flight (changes=0)", async () => {
        const audit = { log: vi.fn() };
        const db = { updatePostMedia: vi.fn().mockReturnValue(0) };
        const bytes = 512;
        global.fetch = vi.fn().mockResolvedValue(imageResponse(bytes)) as unknown as typeof fetch;

        const q = new MediaDownloadQueue({
            audit: audit as never,
            db: db as never,
            cfg: { ...BASE_CFG, max_total_bytes: 1_000_000, storage_dir: storageDir },
        });
        await q.whenReady();
        q.enqueue(post("tw-x", [{ type: "image", url: "https://cdn/x.jpg" }]));

        await q.shutdown(2000);

        // Per-post dir must be gone.
        await expect(fs.access(path.join(storageDir, "tw-x"))).rejects.toBeTruthy();
        expect(audit.log).toHaveBeenCalledWith(
            "system",
            "media_download_post_deleted_midflight",
            "tw-x",
            expect.objectContaining({ freed_bytes: bytes }),
        );
    });

    it("startup sweep deletes stale .tmp files so they don't inflate the budget", async () => {
        const postDir = path.join(storageDir, "tw-stale");
        await fs.mkdir(postDir, { recursive: true });
        await fs.writeFile(path.join(postDir, "0.jpg.tmp"), Buffer.alloc(4096));
        await fs.writeFile(path.join(postDir, "keep.jpg"), Buffer.alloc(1024));

        const audit = { log: vi.fn() };
        const db = { updatePostMedia: vi.fn().mockReturnValue(1) };
        const q = new MediaDownloadQueue({
            audit: audit as never,
            db: db as never,
            cfg: { ...BASE_CFG, storage_dir: storageDir },
        });
        await q.whenReady();

        const remaining = await fs.readdir(postDir);
        expect(remaining.sort()).toEqual(["keep.jpg"]);

        await q.shutdown(10);
    });
});
