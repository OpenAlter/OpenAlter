// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Downloader unit tests — stubbed fetch to exercise size caps, content-type
 * allowlist, retry semantics, and atomic-write cleanup on error.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { downloadPostMedia } from "../../src/media/downloader.js";
import { BytesBudget } from "../../src/media/queue.js";
import type { NormalizedPost } from "../../src/schemas/normalized_post.js";
import type { MediaDownloadConfig } from "../../src/config/schemas.js";

const realFetch = global.fetch;

function audit() { return { log: vi.fn() } as unknown as Parameters<typeof downloadPostMedia>[1]["audit"]; }

const BASE_CFG: MediaDownloadConfig = {
    mode: "all",
    types: ["image", "gif", "video"],
    max_bytes_per_file: 10 * 1024 * 1024,
    max_total_bytes: 100 * 1024 * 1024,
    max_queue_size: 100,
    queue_concurrency: 4,
    per_post_concurrency: 1,
    retries: 2,
    storage_dir: "", // overridden per test
};

function makePost(media: NormalizedPost["media"], id = "tw-1"): NormalizedPost {
    return {
        id,
        platform: "twitter",
        author: { handle: "@a", displayName: "a" },
        content: { text: "t" },
        media,
        timestamps: { created: "2026-04-21T00:00:00Z", scraped: "2026-04-21T00:00:00Z" },
        raw_url: "https://twitter.com/a/status/1",
    };
}

function mockResponse(opts: {
    status?: number;
    contentType?: string;
    body?: Uint8Array;
    contentLength?: number | null;
}): Response {
    const body = opts.body ?? new Uint8Array([0xFF, 0xD8, 0xFF]);
    const contentLength = opts.contentLength === undefined
        ? String(body.byteLength)
        : opts.contentLength === null ? null : String(opts.contentLength);
    const headers = new Headers({ "content-type": opts.contentType ?? "image/jpeg" });
    if (contentLength !== null) headers.set("content-length", contentLength);
    const stream = new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(body); c.close(); },
    });
    return new Response(stream, { status: opts.status ?? 200, headers });
}

let storageDir: string;

beforeEach(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "dl-test-"));
    vi.restoreAllMocks();
});

afterEach(async () => {
    global.fetch = realFetch;
    await fs.rm(storageDir, { recursive: true, force: true });
});

describe("downloadPostMedia", () => {
    it("writes file atomically and populates local_path", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }]);
        const body = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0]);
        global.fetch = vi.fn().mockResolvedValue(mockResponse({ body })) as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir, cfg: { ...BASE_CFG, storage_dir: storageDir },
        });

        expect(updated.media?.[0]?.local_path).toBe("tw-1/0.jpg");
        const written = await fs.readFile(path.join(storageDir, "tw-1/0.jpg"));
        expect(written.byteLength).toBe(body.byteLength);
        // .tmp must be gone after successful rename.
        await expect(fs.access(path.join(storageDir, "tw-1/0.jpg.tmp"))).rejects.toBeTruthy();
    });

    it("rejects a response with a disallowed content-type (text/html)", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }]);
        global.fetch = vi.fn().mockResolvedValue(mockResponse({
            contentType: "text/html",
            body: new TextEncoder().encode("<html>not an image</html>"),
        })) as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir, cfg: { ...BASE_CFG, storage_dir: storageDir },
        });

        expect(updated.media?.[0]?.local_path).toBeUndefined();
        // No tmp file left behind.
        await expect(fs.readdir(path.join(storageDir, "tw-1"))).resolves.toEqual([]);
    });

    it("aborts on oversized Content-Length and leaves no tmp file", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }]);
        global.fetch = vi.fn().mockResolvedValue(mockResponse({
            body: new Uint8Array(10),
            contentLength: 999_999_999,
        })) as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir,
            cfg: { ...BASE_CFG, max_bytes_per_file: 1024, storage_dir: storageDir },
        });

        expect(updated.media?.[0]?.local_path).toBeUndefined();
        await expect(fs.readdir(path.join(storageDir, "tw-1"))).resolves.toEqual([]);
    });

    it("retries on 5xx and succeeds on second attempt", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }]);
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(mockResponse({ status: 503 }))
            .mockResolvedValueOnce(mockResponse({ body: new Uint8Array([0xFF, 0xD8, 0xFF]) }));
        global.fetch = fetchMock as unknown as typeof fetch;

        // Speed up by collapsing backoffs.
        const sleepSpy = vi.spyOn(global, "setTimeout");
        sleepSpy.mockImplementation(((fn: () => void) => { fn(); return 0 as unknown as NodeJS.Timeout; }) as never);

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir,
            cfg: { ...BASE_CFG, retries: 2, storage_dir: storageDir },
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(updated.media?.[0]?.local_path).toBe("tw-1/0.jpg");
    });

    it("does NOT retry on 404", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }]);
        const fetchMock = vi.fn().mockResolvedValue(mockResponse({ status: 404 }));
        global.fetch = fetchMock as unknown as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir,
            cfg: { ...BASE_CFG, retries: 2, storage_dir: storageDir },
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(updated.media?.[0]?.local_path).toBeUndefined();
    });

    it("rejects unsafe post_ids at the FS boundary", async () => {
        const post = makePost([{ type: "image", url: "https://cdn/a.jpg" }], "../evil");
        const fetchMock = vi.fn().mockResolvedValue(mockResponse({ body: new Uint8Array([0]) }));
        global.fetch = fetchMock as unknown as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir, cfg: { ...BASE_CFG, storage_dir: storageDir },
        });

        expect(fetchMock).not.toHaveBeenCalled();
        expect(updated).toBe(post);
    });

    it("skips entries whose type is not in cfg.types", async () => {
        const post = makePost([
            { type: "video", url: "https://cdn/a.mp4" },
            { type: "image", url: "https://cdn/b.jpg" },
        ]);
        const fetchMock = vi.fn().mockResolvedValue(mockResponse({ body: new Uint8Array([0xFF, 0xD8, 0xFF]) }));
        global.fetch = fetchMock as unknown as typeof fetch;

        const budget = new BytesBudget(1_000_000, 0);
        const updated = await downloadPostMedia(post, {
            audit: audit(), budget, storageDir,
            cfg: { ...BASE_CFG, types: ["image"], storage_dir: storageDir },
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(updated.media?.[0]?.local_path).toBeUndefined(); // video skipped
        expect(updated.media?.[1]?.local_path).toBe("tw-1/1.jpg");
    });
});

describe("BytesBudget", () => {
    it("enforces the cap and refunds on release", () => {
        const b = new BytesBudget(100, 0);
        expect(b.tryReserve(60)).toBe(true);
        expect(b.tryReserve(50)).toBe(false);
        b.release(20);
        expect(b.tryReserve(50)).toBe(true);
    });

    it("seeds from existing usage and rejects overflow", () => {
        const b = new BytesBudget(100, 80);
        expect(b.tryReserve(30)).toBe(false);
        expect(b.tryReserve(20)).toBe(true);
    });
});
