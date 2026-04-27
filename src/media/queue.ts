// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import type { NormalizedPost } from "../schemas/normalized_post.js";
import type { MediaDownloadConfig } from "../config/schemas.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import type { DatabaseManager } from "../storage/database.js";
import { downloadPostMedia } from "./downloader.js";

export interface QueueDeps {
    readonly audit: AuditLogger;
    readonly db: DatabaseManager;
    readonly cfg: MediaDownloadConfig;
}

export interface QueueMetrics {
    enqueued: number;
    completed: number;
    failed: number;
    queueOverflow: number;
    skippedBudget: number;
}

/**
 * Shared counter for `max_total_bytes` enforcement.
 *
 * Seeded at queue construction by summing file sizes under `storage_dir`,
 * so an orchestrator restart does NOT silently reset the quota.
 */
export class BytesBudget {
    private used: number;
    constructor(private readonly cap: number, initialUsed: number) {
        this.used = initialUsed;
    }
    tryReserve(bytes: number): boolean {
        if (this.used + bytes > this.cap) return false;
        this.used += bytes;
        return true;
    }
    release(bytes: number): void {
        this.used = Math.max(0, this.used - bytes);
    }
    currentUsed(): number { return this.used; }
}

export class MediaDownloadQueue {
    private readonly queue: NormalizedPost[] = [];
    private readonly inFlight = new Set<Promise<void>>();
    private readonly metrics: QueueMetrics = {
        enqueued: 0, completed: 0, failed: 0, queueOverflow: 0, skippedBudget: 0,
    };
    private stopping = false;
    private budget!: BytesBudget;
    private ready: Promise<void>;

    constructor(private readonly deps: QueueDeps) {
        this.ready = this.init();
    }

    private async init(): Promise<void> {
        const dir = this.deps.cfg.storage_dir;
        await fs.mkdir(dir, { recursive: true });
        // Startup sweep FIRST: delete stale .tmp files from prior crashes so they
        // don't inflate the budget.
        await this.sweepTmpFiles(dir);
        // Then: seed the byte budget from on-disk contents.
        const used = await this.sumDir(dir);
        this.budget = new BytesBudget(this.deps.cfg.max_total_bytes, used);
    }

    private async sweepTmpFiles(root: string): Promise<void> {
        try {
            const entries = await fs.readdir(root, { withFileTypes: true });
            for (const e of entries) {
                if (!e.isDirectory()) continue;
                const sub = path.join(root, e.name);
                const files = await fs.readdir(sub).catch(() => []);
                for (const f of files) {
                    if (f.endsWith(".tmp")) {
                        await fs.unlink(path.join(sub, f)).catch(() => { /* ignore */ });
                    }
                }
            }
        } catch { /* ignore — dir may be empty or missing */ }
    }

    private async sumDir(root: string): Promise<number> {
        let total = 0;
        const walk = async (dir: string): Promise<void> => {
            let entries;
            try {
                entries = await fs.readdir(dir, { withFileTypes: true });
            } catch { return; }
            for (const e of entries) {
                const p = path.join(dir, e.name as string);
                if (e.isDirectory()) await walk(p);
                else if (e.isFile()) {
                    try { total += (await fs.stat(p)).size; } catch { /* ignore */ }
                }
            }
        };
        await walk(root);
        return total;
    }

    async whenReady(): Promise<void> { return this.ready; }
    getMetrics(): Readonly<QueueMetrics> { return this.metrics; }
    getMode(): MediaDownloadConfig["mode"] { return this.deps.cfg.mode; }

    /** Fire-and-forget enqueue. Bounded by `max_queue_size`; overflow drops + logs. */
    enqueue(post: NormalizedPost): void {
        if (this.stopping) return;
        if (this.inFlight.size + this.queue.length >= this.deps.cfg.max_queue_size) {
            this.metrics.queueOverflow++;
            this.deps.audit.log("system", "media_download_queue_overflow", post.id, {
                queue_size: this.queue.length, in_flight: this.inFlight.size,
            });
            return;
        }
        this.metrics.enqueued++;
        this.queue.push(post);
        void this.pump();
    }

    private pump(): void {
        while (
            !this.stopping &&
            this.inFlight.size < this.deps.cfg.queue_concurrency &&
            this.queue.length > 0
        ) {
            const post = this.queue.shift()!;
            const task = this.run(post);
            this.inFlight.add(task);
            task.finally(() => {
                this.inFlight.delete(task);
                this.pump();
            });
        }
    }

    private async run(post: NormalizedPost): Promise<void> {
        try {
            await this.ready;
            const updated = await downloadPostMedia(post, {
                audit: this.deps.audit,
                budget: this.budget,
                storageDir: this.deps.cfg.storage_dir,
                cfg: this.deps.cfg,
            });

            const newMedia = updated.media ?? [];
            const changes = this.deps.db.updatePostMedia(post.id, newMedia);
            if (changes === 0) {
                // Post was deleted mid-flight — remove any files we just wrote
                // and refund the budget. No orphans.
                const postDir = path.join(this.deps.cfg.storage_dir, post.id);
                const freed = await this.sumDir(postDir);
                await fs.rm(postDir, { recursive: true, force: true }).catch(() => { /* ignore */ });
                if (freed > 0) this.budget.release(freed);
                this.deps.audit.log("system", "media_download_post_deleted_midflight", post.id, { freed_bytes: freed });
                return;
            }

            this.metrics.completed++;
        } catch (err) {
            this.metrics.failed++;
            this.deps.audit.log("system", "media_download_failed", post.id, {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    /**
     * Stop accepting new work, wait for in-flight to complete up to `deadlineMs`.
     * Pending queue items are dropped.
     */
    async shutdown(deadlineMs: number): Promise<void> {
        this.stopping = true;
        this.queue.length = 0;
        if (this.inFlight.size === 0) return;
        await Promise.race([
            Promise.allSettled(Array.from(this.inFlight)),
            new Promise<void>((resolve) => setTimeout(resolve, deadlineMs)),
        ]);
    }
}
