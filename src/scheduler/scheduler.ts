// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Scheduler — orchestrates: scrape → runPipeline → audit → persist.
 *
 * Uses a setTimeout chain (not setInterval) so the next cycle is always
 * scheduled after the previous one completes. Continuous mode
 * (`interval_minutes: 0`) chains cycles back-to-back, with a global
 * `min_cycle_interval_seconds` floor to prevent busy-loops on empty scrapes.
 *
 * Failure handling:
 * - Each cycle is wrapped in a Promise.race with an AbortController. When the
 *   cycle exceeds `cycle_timeout_minutes`, the signal aborts in-flight ollama
 *   and scrape work and the cycle is recorded as failed.
 * - Consecutive failures trigger exponential backoff (base/2x/cap). Health
 *   reflects this (healthy → degraded → backoff). The scheduler keeps retrying.
 * - Hard pause is reserved as a safety net at `hard_pause_failures` (default 50).
 *
 * Readiness gate:
 * - On start(), if no platform is connected the scheduler enters
 *   `waiting_for_setup` instead of running cycles. Credentials routes call
 *   `notifyConnectionChanged()` after connect/disconnect to flip the state.
 *
 * @module scheduler/scheduler
 */

import { EventEmitter } from "node:events";
import type {
    SchedulerDependencies,
    SchedulerStatus,
    CycleRunResult,
} from "./types.js";
import {
    getConnectedPlatforms as getConnectedPlatformsFromCreds,
    isAnyPlatformConnected as isAnyPlatformConnectedFromCreds,
    type Platform,
} from "../platforms/connections.js";
import type { CredentialManager } from "../credentials/manager.js";

type SchedulerInternalState =
    | "idle"
    | "running"
    | "paused"
    | "stopped"
    | "waiting_for_setup";

// Null-safe wrappers: if the credential subsystem failed to initialize,
// treat the system as "no platform connected" so the scheduler sits in
// waiting_for_setup instead of crashing.
function getConnectedPlatforms(creds: CredentialManager | null): readonly Platform[] {
    return creds ? getConnectedPlatformsFromCreds(creds) : [];
}
function isAnyPlatformConnected(creds: CredentialManager | null): boolean {
    return creds ? isAnyPlatformConnectedFromCreds(creds) : false;
}

export class Scheduler extends EventEmitter {
    readonly name = "scheduler";

    private _state: SchedulerInternalState = "idle";
    private _currentCycle = false;
    private _timer: ReturnType<typeof setTimeout> | null = null;
    private _nextCycleAtMs: number | null = null;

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

        // Readiness gate (sync, before any await — no race window).
        if (!isAnyPlatformConnected(this.deps.credentials)) {
            this._state = "waiting_for_setup";
            this.emit("scheduler:waiting_for_setup", { reason: "no_platform_connected" });
            this.deps.audit.log("system", "scheduler_waiting_for_setup", "scheduler", {
                reason: "no_platform_connected",
            });
            this.persistState();
            return;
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
        this._nextCycleAtMs = null;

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
        this._nextCycleAtMs = null;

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

    /**
     * Called by credentials routes after connect or disconnect. Flips between
     * `waiting_for_setup` and `running` based on current platform connection
     * state. Symmetric: a disconnect-while-running transitions to
     * `waiting_for_setup` so the scheduler doesn't hammer with no creds.
     */
    notifyConnectionChanged(): void {
        const connected = isAnyPlatformConnected(this.deps.credentials);

        if (this._state === "waiting_for_setup" && connected) {
            this._state = "running";
            this._consecutiveFailures = 0;
            this.emit("scheduler:started", {});
            this.deps.audit.log("system", "scheduler_started", "scheduler", {
                reason: "platform_connected",
            });
            // Kick off chain. First cycle runs immediately on next tick.
            this.scheduleNext();
            return;
        }

        if (this._state === "running" && !connected) {
            if (this._timer) {
                clearTimeout(this._timer);
                this._timer = null;
            }
            this._nextCycleAtMs = null;
            this._state = "waiting_for_setup";
            this.emit("scheduler:waiting_for_setup", { reason: "disconnected" });
            this.deps.audit.log("system", "scheduler_waiting_for_setup", "scheduler", {
                reason: "disconnected",
            });
            this.persistState();
        }
    }

    getStatus(): SchedulerStatus {
        const connectedPlatforms = getConnectedPlatforms(this.deps.credentials);

        let health: SchedulerStatus["health"] = "healthy";
        if (this._state === "running") {
            if (this._consecutiveFailures === 0) {
                health = "healthy";
            } else if (this._consecutiveFailures < this.deps.config.max_consecutive_failures) {
                health = "degraded";
            } else {
                health = "backoff";
            }
        }

        return {
            state: this._state,
            health,
            currentCycle: this._currentCycle,
            lastCycleAt: this._lastCycleAt,
            lastCycleResult: this._lastCycleResult,
            consecutiveFailures: this._consecutiveFailures,
            totalCycles: this._totalCycles,
            nextCycleAt: this._nextCycleAtMs !== null
                ? new Date(this._nextCycleAtMs).toISOString()
                : null,
            nextCycleDelayMs: this._nextCycleAtMs !== null
                ? Math.max(0, this._nextCycleAtMs - Date.now())
                : null,
            intervalMinutes: this.deps.config.interval_minutes,
            cycleTimeoutMinutes: this.deps.config.cycle_timeout_minutes,
            connectedPlatforms,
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

        const controller = new AbortController();
        const timeoutMs = this.deps.config.cycle_timeout_minutes * 60_000;
        const timeoutHandle = setTimeout(() => {
            controller.abort(new Error(
                `cycle exceeded timeout (${this.deps.config.cycle_timeout_minutes}m)`,
            ));
        }, timeoutMs);

        try {
            // 1. Audit
            this.deps.audit.log("system", "cycle_started", "scheduler", {
                adapter: this.deps.adapter.name,
                trigger,
            });

            // 2. Scrape
            const scrapeResult = await this.deps.adapter.scrape({ signal: controller.signal });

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
            const pipelineResult = await this.deps.runPipeline(
                scrapeResult.posts,
                { signal: controller.signal },
            );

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
            const errorMessage = (error as Error).message ?? String(error);
            const result: CycleRunResult = {
                success: false,
                outcome: "error",
                error: errorMessage,
                durationMs: Date.now() - startTime,
            };
            this.deps.audit.log("system", "cycle_failed", "scheduler", {
                error: errorMessage,
                trigger,
            });
            this.updateStateAfterCycle(result);
            this.emit("cycle:error", { error: error as Error });
            return result;
        } finally {
            clearTimeout(timeoutHandle);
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
            this._lastCycleResult = "partial";
            this._consecutiveFailures++;
        }

        if (this._consecutiveFailures >= this.deps.config.hard_pause_failures) {
            this.autoPause();
        }

        this.persistState();
    }

    private autoPause(): void {
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = null;
        }
        this._nextCycleAtMs = null;
        this._state = "paused";

        const reason = `${this._consecutiveFailures} consecutive failures reached hard cap (${this.deps.config.hard_pause_failures})`;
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

        let delayMs: number;
        if (this._consecutiveFailures === 0) {
            const intervalMs = this.deps.config.interval_minutes * 60_000;
            const floorMs = this.deps.config.min_cycle_interval_seconds * 1_000;
            delayMs = Math.max(intervalMs, floorMs);
        } else {
            const base = this.deps.config.backoff_base_seconds;
            const cap = this.deps.config.backoff_max_seconds;
            const exp = Math.min(base * 2 ** (this._consecutiveFailures - 1), cap);
            delayMs = exp * 1000;
        }

        this._nextCycleAtMs = Date.now() + delayMs;
        this._timer = setTimeout(async () => {
            if (this._state !== "running") return;
            await this.executeCycle("scheduled");
            this.scheduleNext();
        }, delayMs);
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
