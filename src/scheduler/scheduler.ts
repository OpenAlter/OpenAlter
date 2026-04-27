// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 2 — Scheduler
 *
 * Periodically orchestrates: scrape → runPipeline → audit → persist.
 * Uses setTimeout chain (not setInterval), EventEmitter for events,
 * auto-pause on consecutive failures, and state persistence to SQLite.
 *
 * @module scheduler/scheduler
 */

import { EventEmitter } from "node:events";
import type {
    SchedulerDependencies,
    SchedulerStatus,
    CycleRunResult,
} from "./types.js";

export class Scheduler extends EventEmitter {
    readonly name = "scheduler";

    private _state: "idle" | "running" | "paused" | "stopped" = "idle";
    private _currentCycle = false;
    private _timer: ReturnType<typeof setTimeout> | null = null;

    private _lastCycleAt: string | null = null;
    private _lastCycleResult: "success" | "partial" | "failure" | "empty" | null = null;
    private _consecutiveFailures = 0;
    private _totalCycles = 0;

    // Promise-based cycle completion (for graceful stop)
    private _cycleCompleteResolve: (() => void) | null = null;

    constructor(private readonly deps: SchedulerDependencies) {
        super();
        this.loadPersistedState();
    }

    // ── Public API ────────────────────────────────────────────

    async start(): Promise<void> {
        if (this._state !== "idle" && this._state !== "stopped") {
            throw new Error("Scheduler already running or paused");
        }

        this._state = "running";
        this.emit("scheduler:started", {});
        this.deps.audit.log("system", "scheduler_started", "scheduler");

        // Immediate first cycle
        await this.executeCycle("scheduled");

        // Start scheduling chain
        this.scheduleNext();
    }

    async stop(): Promise<void> {
        if (this._state === "stopped" || this._state === "idle") return;

        // Cancel pending timer
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }

        // Wait for current cycle to complete (Promise-based — no polling)
        if (this._currentCycle) {
            await new Promise<void>((resolve) => {
                this._cycleCompleteResolve = resolve;
            });
        }

        this._state = "stopped";
        this.persistState();
        this.emit("scheduler:stopped", {});
        this.deps.audit.log("system", "scheduler_stopped", "scheduler");
    }

    async trigger(): Promise<CycleRunResult> {
        if (this._currentCycle) {
            throw new Error("Cycle already in progress");
        }
        return this.executeCycle("manual");
    }

    pause(): void {
        if (this._state !== "running") return;

        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }

        this._state = "paused";
        this.emit("scheduler:paused", {
            reason: "manual",
            consecutiveFailures: this._consecutiveFailures,
        });
        this.deps.audit.log("system", "scheduler_paused", "scheduler", {
            reason: "manual",
        });
    }

    resume(): void {
        if (this._state !== "paused") return;

        this._state = "running";
        this._consecutiveFailures = 0;
        this.scheduleNext();
        this.emit("scheduler:resumed", {});
        this.deps.audit.log("system", "scheduler_resumed", "scheduler");
    }

    getStatus(): SchedulerStatus {
        return {
            state: this._state,
            currentCycle: this._currentCycle,
            lastCycleAt: this._lastCycleAt,
            lastCycleResult: this._lastCycleResult,
            consecutiveFailures: this._consecutiveFailures,
            totalCycles: this._totalCycles,
            nextCycleAt: this._timer
                ? new Date(Date.now() + this.deps.config.interval_minutes * 60_000).toISOString()
                : null,
            intervalMinutes: this.deps.config.interval_minutes,
        };
    }

    // ── Private: Core cycle ───────────────────────────────────

    private async executeCycle(trigger: "scheduled" | "manual"): Promise<CycleRunResult> {
        if (this._currentCycle) {
            throw new Error("Cycle already in progress");
        }

        this._currentCycle = true;
        this.emit("cycle:start", { trigger });
        const startTime = Date.now();

        try {
            // 1. Audit
            this.deps.audit.log("system", "cycle_started", "scheduler", {
                adapter: this.deps.adapter.name,
                trigger,
            });

            // 2. Scrape
            const scrapeResult = await this.deps.adapter.scrape();

            // 3. Empty check — pipeline NOT called
            if (scrapeResult.posts.length === 0) {
                const result: CycleRunResult = {
                    success: true,
                    outcome: "empty",
                    scrapeMetadata: scrapeResult.metadata,
                    durationMs: Date.now() - startTime,
                };
                this.deps.audit.log("system", "cycle_empty", "scheduler", {
                    source: scrapeResult.metadata.source,
                });
                this.updateStateAfterCycle(result);
                this.emit("cycle:complete", result);
                return result;
            }

            // 4. Pipeline
            const pipelineResult = await this.deps.runPipeline(scrapeResult.posts);

            // 5. Build result
            const result: CycleRunResult = {
                success: pipelineResult.success,
                outcome: "complete",
                scrapeMetadata: scrapeResult.metadata,
                pipelineResult,
                durationMs: Date.now() - startTime,
            };

            // 6. Audit
            this.deps.audit.log("system", "cycle_completed", "scheduler", {
                posts_scraped: scrapeResult.metadata.rawCount,
                posts_valid: scrapeResult.metadata.validCount,
                posts_shown: pipelineResult.stats.postsShown,
                posts_filtered: pipelineResult.stats.postsFiltered,
                duration_ms: result.durationMs,
                trigger,
            });

            // 7. State update
            this.updateStateAfterCycle(result);
            this.emit("cycle:complete", result);
            return result;
        } catch (error) {
            const result: CycleRunResult = {
                success: false,
                outcome: "error",
                error: (error as Error).message,
                durationMs: Date.now() - startTime,
            };
            this.deps.audit.log("system", "cycle_failed", "scheduler", {
                error: (error as Error).message,
                trigger,
            });
            this.updateStateAfterCycle(result);
            this.emit("cycle:error", { error: error as Error });
            return result;
        } finally {
            this._currentCycle = false;
            // Resolve Promise for graceful stop
            if (this._cycleCompleteResolve) {
                this._cycleCompleteResolve();
                this._cycleCompleteResolve = null;
            }
        }
    }

    // ── Private: State management ─────────────────────────────

    private updateStateAfterCycle(result: CycleRunResult): void {
        this._totalCycles++;
        this._lastCycleAt = new Date().toISOString();

        if (result.outcome === "empty") {
            this._lastCycleResult = "empty";
            this._consecutiveFailures = 0;
        } else if (result.success) {
            this._lastCycleResult = "success";
            this._consecutiveFailures = 0;
        } else if (result.outcome === "error") {
            this._lastCycleResult = "failure";
            this._consecutiveFailures++;
        } else {
            // Pipeline returned success=false with outcome='complete'
            this._lastCycleResult = "partial";
            this._consecutiveFailures++;
        }

        if (this._consecutiveFailures >= this.deps.config.max_consecutive_failures) {
            this.autoPause();
        }

        this.persistState();
    }

    private autoPause(): void {
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }
        this._state = "paused";

        const reason = `${this._consecutiveFailures} consecutive failures reached max (${this.deps.config.max_consecutive_failures})`;
        this.emit("scheduler:paused", {
            reason,
            consecutiveFailures: this._consecutiveFailures,
        });
        this.deps.audit.log("system", "scheduler_paused", "scheduler", {
            reason,
            consecutive_failures: this._consecutiveFailures,
        });
    }

    // ── Private: Scheduling ───────────────────────────────────

    private scheduleNext(): void {
        if (this._state !== "running") return;

        this._timer = setTimeout(async () => {
            if (this._state !== "running") return;
            await this.executeCycle("scheduled");
            this.scheduleNext();
        }, this.deps.config.interval_minutes * 60 * 1000);
    }

    // ── Private: Persistence ──────────────────────────────────

    private loadPersistedState(): void {
        try {
            const totalCycles = this.deps.db.getSchedulerState("total_cycles");
            if (totalCycles !== null) this._totalCycles = parseInt(totalCycles, 10);
            const lastCycleAt = this.deps.db.getSchedulerState("last_cycle_at");
            if (lastCycleAt !== null) this._lastCycleAt = lastCycleAt;
            const failures = this.deps.db.getSchedulerState("consecutive_failures");
            if (failures !== null) this._consecutiveFailures = parseInt(failures, 10);
        } catch {
            // DB read failed — start fresh
        }
    }

    private persistState(): void {
        try {
            this.deps.db.setSchedulerState("total_cycles", String(this._totalCycles));
            this.deps.db.setSchedulerState("last_cycle_at", this._lastCycleAt ?? "");
            this.deps.db.setSchedulerState("consecutive_failures", String(this._consecutiveFailures));
            this.deps.db.setSchedulerState("status", this._state);
        } catch {
            // DB write failed — don't crash scheduler
        }
    }
}
