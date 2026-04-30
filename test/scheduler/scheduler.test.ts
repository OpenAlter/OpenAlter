// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Scheduler tests — lifecycle, cycles, scheduling (fake timers), persistence,
 * backoff, hard pause, readiness gate, cycle timeout, events, graceful stop,
 * audit.
 */

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { Scheduler } from "../../src/scheduler/scheduler.js";
import type {
    SchedulerDependencies,
    PipelineCycleResult,
} from "../../src/scheduler/types.js";
import type { ScraperResult } from "../../src/scraper/index.js";
import type { CredentialManager } from "../../src/credentials/manager.js";

// ── Helpers ───────────────────────────────────────────────────

function mockPost() {
    return {
        id: `post-${Math.random().toString(36).slice(2)}`,
        platform: "twitter" as const,
        author: { handle: "testuser", displayName: "Test User" },
        content: { text: "Test post content.", lang: "en" },
        timestamps: {
            created: "2026-02-28T10:00:00.000Z",
            scraped: "2026-02-28T10:05:00.000Z",
        },
        raw_url: "https://x.com/testuser/status/1",
    };
}

function mockPipelineResult(overrides?: Partial<PipelineCycleResult>): PipelineCycleResult {
    return {
        success: true,
        stats: { totalPosts: 1, postsShown: 1, postsFiltered: 0, processingTimeMs: 100 },
        ...overrides,
    };
}

function mockScrapeResult(posts = [mockPost()]): ScraperResult {
    return {
        posts,
        metadata: {
            source: "mock",
            scrapedAt: new Date().toISOString(),
            rawCount: posts.length,
            invalidCount: 0,
            validCount: posts.length,
        },
    };
}

function mockCredentials(twitterStatus: "active" | "expired" | "not_configured" = "active"): CredentialManager {
    return {
        getStatus: vi.fn().mockReturnValue(twitterStatus),
    } as unknown as CredentialManager;
}

function createMockDeps(overrides?: Partial<SchedulerDependencies>): SchedulerDependencies {
    return {
        adapter: {
            name: "mock",
            scrape: vi.fn().mockResolvedValue(mockScrapeResult()),
            healthCheck: vi.fn().mockResolvedValue({ ok: true, message: "ok" }),
        },
        runPipeline: vi.fn().mockResolvedValue(mockPipelineResult()),
        db: {
            getSchedulerState: vi.fn().mockReturnValue(null),
            setSchedulerState: vi.fn(),
        } as unknown as SchedulerDependencies["db"],
        audit: {
            log: vi.fn(),
        } as unknown as SchedulerDependencies["audit"],
        config: {
            enabled: true,
            interval_minutes: 30,
            min_cycle_interval_seconds: 0,
            cycle_timeout_minutes: 60,
            max_consecutive_failures: 3,
            backoff_base_seconds: 30,
            backoff_max_seconds: 1800,
            // Tests assert "auto-pause at 3 failures" semantics — keep the threshold
            // there for legacy assertions. New backoff/timeout tests override per-case.
            hard_pause_failures: 3,
            adapter: "file" as const,
        },
        credentials: mockCredentials("active"),
        ...overrides,
    };
}

// ── Tests ─────────────────────────────────────────────────────

describe("Scheduler", () => {
    // ══════════════════════════════════════════════════════════
    // Group 1: Lifecycle (no fake timers)
    // ══════════════════════════════════════════════════════════

    describe("lifecycle", () => {
        it("#3: start already running → throws", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await s.start();
            await expect(s.start()).rejects.toThrow(/already running/i);
            await s.stop();
        });

        it("#4: stop on idle scheduler → no error", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await expect(s.stop()).resolves.toBeUndefined();
        });

        it("#20: getStatus idle", () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            const status = s.getStatus();
            expect(status.state).toBe("idle");
            expect(status.totalCycles).toBe(0);
            expect(status.currentCycle).toBe(false);
            expect(status.lastCycleAt).toBeNull();
            expect(status.nextCycleAt).toBeNull();
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 2: Single cycle (trigger, no scheduling)
    // ══════════════════════════════════════════════════════════

    describe("single cycle", () => {
        it("#7: trigger runs one cycle, returns CycleRunResult", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            const result = await s.trigger();
            expect(result.success).toBe(true);
            expect(result.outcome).toBe("complete");
            expect(deps.runPipeline).toHaveBeenCalledOnce();
        });

        it("#13: empty scrape → cycle_empty, runPipeline NOT called", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockResolvedValue(mockScrapeResult([]));
            const s = new Scheduler(deps);
            const result = await s.trigger();
            expect(result.outcome).toBe("empty");
            expect(deps.runPipeline).not.toHaveBeenCalled();
        });

        it("#14: empty scrape is NOT a failure", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockResolvedValue(mockScrapeResult([]));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(s.getStatus().consecutiveFailures).toBe(0);
        });

        it("#15: adapter throws → cycle_failed, failures++", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockRejectedValue(new Error("disk error"));
            const s = new Scheduler(deps);
            const result = await s.trigger();
            expect(result.outcome).toBe("error");
            expect(result.error).toBe("disk error");
            expect(s.getStatus().consecutiveFailures).toBe(1);
        });

        it("#16: pipeline failure → failures++", async () => {
            const deps = createMockDeps();
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(s.getStatus().consecutiveFailures).toBe(1);
        });

        it("#17: pipeline success resets failures", async () => {
            const deps = createMockDeps();
            // First: fail
            deps.runPipeline = vi.fn()
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValueOnce(mockPipelineResult({ success: true }));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(s.getStatus().consecutiveFailures).toBe(1);
            await s.trigger();
            expect(s.getStatus().consecutiveFailures).toBe(0);
        });

        it("#26: audit cycle_started logged", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await s.trigger();
            expect(deps.audit.log).toHaveBeenCalledWith(
                "system", "cycle_started", "scheduler",
                expect.objectContaining({ trigger: "manual" }),
            );
        });

        it("#27: audit cycle_completed with stats", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await s.trigger();
            expect(deps.audit.log).toHaveBeenCalledWith(
                "system", "cycle_completed", "scheduler",
                expect.objectContaining({
                    posts_shown: 1,
                    trigger: "manual",
                }),
            );
        });

        it("#28: audit cycle_failed on error", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockRejectedValue(new Error("boom"));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(deps.audit.log).toHaveBeenCalledWith(
                "system", "cycle_failed", "scheduler",
                expect.objectContaining({ error: "boom" }),
            );
        });

        it("#29: audit cycle_empty on 0 posts", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockResolvedValue(mockScrapeResult([]));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(deps.audit.log).toHaveBeenCalledWith(
                "system", "cycle_empty", "scheduler",
                expect.objectContaining({ source: "mock" }),
            );
        });

        it("#33: _currentCycle reset in finally on error", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockRejectedValue(new Error("fail"));
            const s = new Scheduler(deps);
            await s.trigger();
            expect(s.getStatus().currentCycle).toBe(false);
        });

        it("#34: totalCycles counts empty cycles", async () => {
            const deps = createMockDeps();
            deps.adapter.scrape = vi.fn().mockResolvedValue(mockScrapeResult([]));
            const s = new Scheduler(deps);
            await s.trigger();
            await s.trigger();
            expect(s.getStatus().totalCycles).toBe(2);
        });

        it("#21: getStatus after cycle → running/totalCycles", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await s.trigger();
            const status = s.getStatus();
            // trigger doesn't change state to 'running', it stays idle
            expect(status.totalCycles).toBe(1);
            expect(status.lastCycleResult).toBe("success");
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 3: Scheduling (FAKE TIMERS)
    // ══════════════════════════════════════════════════════════

    describe("scheduling", () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it("#1: start → immediate first cycle", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            expect(deps.runPipeline).toHaveBeenCalledOnce();
            await s.stop();
        });

        it("#2: start → scheduled second cycle after interval", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
            expect(deps.runPipeline).toHaveBeenCalledTimes(2);
            await s.stop();
        });

        it("#6: stop cancels timer → no new cycle", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            await s.stop();
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
        });

        it("#9: pause stops scheduling", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            s.pause();
            await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
            // Only the initial cycle should have run
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
        });

        it("#11: resume restarts scheduling", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            s.pause();
            s.resume();
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
            // Initial cycle + resumed cycle
            expect(deps.runPipeline).toHaveBeenCalledTimes(2);
            await s.stop();
        });

        it("#19: auto-pause cancels timer → no further cycles", async () => {
            const deps = createMockDeps();
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start(); // cycle 1 (fail)
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000); // cycle 2 (fail)
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000); // cycle 3 (fail → auto-pause)
            // After auto-pause, no more cycles
            const callCount = (deps.runPipeline as ReturnType<typeof vi.fn>).mock.calls.length;
            await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
            expect(deps.runPipeline).toHaveBeenCalledTimes(callCount);
            expect(s.getStatus().state).toBe("paused");
        });

        it("#22: getStatus.nextCycleAt set while running", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            const status = s.getStatus();
            expect(status.state).toBe("running");
            expect(status.nextCycleAt).not.toBeNull();
            await s.stop();
        });

        it("#35: setTimeout chain — interval starts after cycle completes", async () => {
            const deps = createMockDeps();
            const callTimes: number[] = [];
            deps.runPipeline = vi.fn().mockImplementation(async () => {
                callTimes.push(Date.now());
                return mockPipelineResult();
            });
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start(); // cycle 1 at t=0
            expect(callTimes).toHaveLength(1);
            // Advance by interval — second cycle should fire
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
            expect(callTimes).toHaveLength(2);
            // The gap between calls should be >= interval
            expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(30 * 60 * 1000);
            await s.stop();
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 4: Auto-pause
    // ══════════════════════════════════════════════════════════

    describe("auto-pause", () => {
        it("#12: resume resets consecutiveFailures", async () => {
            const deps = createMockDeps();
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            await s.trigger();
            await s.trigger();
            expect(s.getStatus().consecutiveFailures).toBe(2);
            // Manually pause then resume
            s.pause(); // noop since idle, but that's ok
            // Force state to paused for resume test
            // Actually trigger doesn't change state, let's use a different approach:
            // We need to go through start() to get to 'running', then pause()
        });

        it("#18: auto-pause at max failures", async () => {
            const deps = createMockDeps();
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            const pauseHandler = vi.fn();
            s.on("scheduler:paused", pauseHandler);

            await s.trigger(); // fail 1
            await s.trigger(); // fail 2
            await s.trigger(); // fail 3 → auto-pause

            expect(s.getStatus().state).toBe("paused");
            expect(pauseHandler).toHaveBeenCalledOnce();
            expect(s.getStatus().consecutiveFailures).toBe(3);
        });

        it("#25: scheduler:paused event includes reason and failure count", async () => {
            const deps = createMockDeps();
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            const pauseHandler = vi.fn();
            s.on("scheduler:paused", pauseHandler);

            await s.trigger();
            await s.trigger();
            await s.trigger(); // auto-pause

            expect(pauseHandler).toHaveBeenCalledWith(
                expect.objectContaining({
                    consecutiveFailures: 3,
                    reason: expect.stringContaining("3 consecutive failures"),
                }),
            );
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 5: Persistence
    // ══════════════════════════════════════════════════════════

    describe("persistence", () => {
        it("#30: state persist after cycle", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            await s.trigger();
            expect(deps.db.setSchedulerState).toHaveBeenCalledWith("total_cycles", "1");
            expect(deps.db.setSchedulerState).toHaveBeenCalledWith("consecutive_failures", "0");
        });

        it("#31: state load on construct", () => {
            const deps = createMockDeps();
            (deps.db.getSchedulerState as ReturnType<typeof vi.fn>)
                .mockImplementation((key: string) => {
                    if (key === "total_cycles") return "10";
                    if (key === "last_cycle_at") return "2026-02-28T10:00:00.000Z";
                    if (key === "consecutive_failures") return "2";
                    return null;
                });

            const s = new Scheduler(deps);
            const status = s.getStatus();
            expect(status.totalCycles).toBe(10);
            expect(status.lastCycleAt).toBe("2026-02-28T10:00:00.000Z");
            expect(status.consecutiveFailures).toBe(2);
        });

        it("#32: state load failure → fresh start", () => {
            const deps = createMockDeps();
            (deps.db.getSchedulerState as ReturnType<typeof vi.fn>)
                .mockImplementation(() => { throw new Error("DB error"); });

            const s = new Scheduler(deps);
            const status = s.getStatus();
            expect(status.totalCycles).toBe(0);
            expect(status.consecutiveFailures).toBe(0);
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 6: Events
    // ══════════════════════════════════════════════════════════

    describe("events", () => {
        it("#23: cycle:start event fires with trigger", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            const handler = vi.fn();
            s.on("cycle:start", handler);
            await s.trigger();
            expect(handler).toHaveBeenCalledWith({ trigger: "manual" });
        });

        it("#24: cycle:complete event fires with CycleRunResult", async () => {
            const deps = createMockDeps();
            const s = new Scheduler(deps);
            const handler = vi.fn();
            s.on("cycle:complete", handler);
            await s.trigger();
            expect(handler).toHaveBeenCalledWith(
                expect.objectContaining({
                    success: true,
                    outcome: "complete",
                }),
            );
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 7: Graceful stop
    // ══════════════════════════════════════════════════════════

    describe("graceful stop", () => {
        it("#5: stop waits for current cycle to complete", async () => {
            const deps = createMockDeps();
            let resolveRun!: () => void;
            deps.runPipeline = vi.fn().mockImplementation(
                () => new Promise<PipelineCycleResult>((resolve) => {
                    resolveRun = () => resolve(mockPipelineResult());
                }),
            );
            const s = new Scheduler(deps);
            s.setMaxListeners(20);

            // Start triggers first cycle which blocks
            const startPromise = s.start();
            // Give the cycle a moment to start
            await new Promise((r) => setTimeout(r, 10));

            // Stop should wait for cycle
            const stopPromise = s.stop();

            // Resolve the pipeline
            resolveRun();

            await startPromise;
            await stopPromise;

            expect(s.getStatus().state).toBe("stopped");
            expect(s.getStatus().currentCycle).toBe(false);
        });

        it("#8: trigger during running cycle → throws", async () => {
            const deps = createMockDeps();
            let resolveRun!: () => void;
            deps.runPipeline = vi.fn().mockImplementation(
                () => new Promise<PipelineCycleResult>((resolve) => {
                    resolveRun = () => resolve(mockPipelineResult());
                }),
            );
            const s = new Scheduler(deps);
            s.setMaxListeners(20);

            const startPromise = s.start();
            await new Promise((r) => setTimeout(r, 10));

            await expect(s.trigger()).rejects.toThrow(/already in progress/i);

            resolveRun();
            await startPromise;
            await s.stop();
        });

        it("#10: pause during cycle → cycle completes", async () => {
            const deps = createMockDeps();
            let resolveRun!: () => void;
            deps.runPipeline = vi.fn().mockImplementation(
                () => new Promise<PipelineCycleResult>((resolve) => {
                    resolveRun = () => resolve(mockPipelineResult());
                }),
            );
            const s = new Scheduler(deps);
            s.setMaxListeners(20);

            const startPromise = s.start();
            await new Promise((r) => setTimeout(r, 10));

            s.pause();

            resolveRun();
            await startPromise;

            expect(s.getStatus().state).toBe("paused");
            expect(deps.runPipeline).toHaveBeenCalledOnce();
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 8: Resume (requires running state first)
    // ══════════════════════════════════════════════════════════

    describe("resume", () => {
        it("#12 (full): resume resets consecutiveFailures", async () => {
            vi.useFakeTimers();
            const deps = createMockDeps();
            // Start with one failure so consecutiveFailures > 0, then pause and
            // resume; resume must zero the counter.
            deps.runPipeline = vi.fn()
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValue(mockPipelineResult({ success: true }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);

            await s.start(); // cycle 1 = fail → failures=1
            expect(s.getStatus().consecutiveFailures).toBe(1);

            s.pause();
            s.resume();
            expect(s.getStatus().consecutiveFailures).toBe(0);

            await s.stop();
            vi.useRealTimers();
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 8: Continuous mode + min-interval floor
    // ══════════════════════════════════════════════════════════

    describe("continuous mode", () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it("interval_minutes: 0 → cycles chain back-to-back", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 0,
                    min_cycle_interval_seconds: 0,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
            // Continuous mode: each cycle queues the next at delay=0, so
            // draining the macrotask queue fires multiple in succession.
            await vi.advanceTimersByTimeAsync(1);
            expect((deps.runPipeline as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
            await s.stop();
        });

        it("min_cycle_interval_seconds floor delays continuous mode", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 0,
                    min_cycle_interval_seconds: 60,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            // Cycle 1 already fired in start(). Cycle 2 should NOT fire until 60s.
            await vi.advanceTimersByTimeAsync(30_000);
            expect(deps.runPipeline).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(30_001);
            expect(deps.runPipeline).toHaveBeenCalledTimes(2);
            await s.stop();
        });

        it("empty scrape with continuous mode does not busy-loop", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 0,
                    min_cycle_interval_seconds: 60,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            deps.adapter.scrape = vi.fn().mockResolvedValue(mockScrapeResult([]));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            const scrapeCalls1 = (deps.adapter.scrape as ReturnType<typeof vi.fn>).mock.calls.length;
            // Within the first 60s window, no further cycle.
            await vi.advanceTimersByTimeAsync(30_000);
            expect((deps.adapter.scrape as ReturnType<typeof vi.fn>).mock.calls.length).toBe(scrapeCalls1);
            await vi.advanceTimersByTimeAsync(30_001);
            expect((deps.adapter.scrape as ReturnType<typeof vi.fn>).mock.calls.length).toBe(scrapeCalls1 + 1);
            await s.stop();
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 9: Cycle timeout (AbortSignal)
    // ══════════════════════════════════════════════════════════

    describe("cycle timeout", () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it("hung pipeline aborted after cycle_timeout_minutes; cycle marked failed", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 30,
                    min_cycle_interval_seconds: 0,
                    cycle_timeout_minutes: 1,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            // runPipeline awaits the abort signal forever; resolves only when aborted.
            deps.runPipeline = vi.fn().mockImplementation(
                (_posts, options?: { signal?: AbortSignal }) =>
                    new Promise((_, reject) => {
                        const signal = options?.signal;
                        if (!signal) return;
                        if (signal.aborted) reject(signal.reason);
                        signal.addEventListener("abort", () => reject(signal.reason));
                    }),
            );
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            const triggerPromise = s.trigger();
            await vi.advanceTimersByTimeAsync(60_001);
            const result = await triggerPromise;
            expect(result.outcome).toBe("error");
            expect(result.error).toMatch(/timeout/i);
            expect(s.getStatus().currentCycle).toBe(false);
            expect(s.getStatus().consecutiveFailures).toBe(1);
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 10: Backoff (replaces auto-pause-after-3)
    // ══════════════════════════════════════════════════════════

    describe("backoff", () => {
        beforeEach(() => vi.useFakeTimers());
        afterEach(() => vi.useRealTimers());

        it("after 3 failures, next cycle delay = 30s * 2^2 = 120s", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 30,
                    min_cycle_interval_seconds: 0,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.trigger(); // failures=1
            await s.trigger(); // failures=2
            await s.trigger(); // failures=3 → hits hard_pause threshold (50, so still running)
            // Manually start the chain to compute next delay
            // Use direct getStatus while running — simulate via a fresh Scheduler that starts.

            // Use a fresh scheduler that runs through start() to populate _nextCycleAtMs
            const deps2 = createMockDeps({
                config: deps.config,
            });
            deps2.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s2 = new Scheduler(deps2);
            s2.setMaxListeners(20);
            await s2.start(); // failures=1
            await vi.advanceTimersByTimeAsync(30_000); // backoff 30s → cycle 2 (failures=2)
            await vi.advanceTimersByTimeAsync(60_000); // backoff 60s → cycle 3 (failures=3)
            const status = s2.getStatus();
            expect(status.consecutiveFailures).toBe(3);
            // Next delay = 30s * 2^2 = 120000ms
            expect(status.nextCycleDelayMs).toBeGreaterThan(110_000);
            expect(status.nextCycleDelayMs).toBeLessThanOrEqual(120_000);
            expect(status.health).toBe("backoff");
            await s2.stop();
        });

        it("success after backoff resets failure counter and uses interval", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 5,
                    min_cycle_interval_seconds: 0,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 10,
                    backoff_max_seconds: 60,
                    hard_pause_failures: 50,
                    adapter: "file",
                },
            });
            // First two cycles fail, third succeeds.
            deps.runPipeline = vi.fn()
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValueOnce(mockPipelineResult({ success: true }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start(); // cycle 1, fail, failures=1
            await vi.advanceTimersByTimeAsync(10_000); // backoff 10s → cycle 2, fail, failures=2
            await vi.advanceTimersByTimeAsync(20_000); // backoff 20s → cycle 3, success
            const status = s.getStatus();
            expect(status.consecutiveFailures).toBe(0);
            expect(status.health).toBe("healthy");
            expect(status.nextCycleDelayMs).toBeGreaterThanOrEqual(5 * 60_000 - 10);
            await s.stop();
        });

        it("hard pause at hard_pause_failures threshold", async () => {
            const deps = createMockDeps({
                config: {
                    enabled: true,
                    interval_minutes: 30,
                    min_cycle_interval_seconds: 0,
                    cycle_timeout_minutes: 60,
                    max_consecutive_failures: 3,
                    backoff_base_seconds: 30,
                    backoff_max_seconds: 1800,
                    hard_pause_failures: 5,
                    adapter: "file",
                },
            });
            deps.runPipeline = vi.fn().mockResolvedValue(mockPipelineResult({ success: false }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            for (let i = 0; i < 5; i++) {
                await s.trigger();
            }
            expect(s.getStatus().state).toBe("paused");
            expect(s.getStatus().consecutiveFailures).toBe(5);
        });
    });

    // ══════════════════════════════════════════════════════════
    // Group 11: Readiness gate (waiting_for_setup)
    // ══════════════════════════════════════════════════════════

    describe("readiness gate", () => {
        it("start() with no platform → waiting_for_setup, no cycle runs", async () => {
            const deps = createMockDeps({ credentials: mockCredentials("not_configured") });
            const s = new Scheduler(deps);
            s.setMaxListeners(20);
            await s.start();
            expect(s.getStatus().state).toBe("waiting_for_setup");
            expect(deps.runPipeline).not.toHaveBeenCalled();
        });

        it("notifyConnectionChanged → waiting_for_setup → running on connect", async () => {
            vi.useFakeTimers();
            try {
                const creds = mockCredentials("not_configured");
                const deps = createMockDeps({ credentials: creds });
                const s = new Scheduler(deps);
                s.setMaxListeners(20);
                await s.start();
                expect(s.getStatus().state).toBe("waiting_for_setup");

                // Flip credentials to active
                (creds.getStatus as ReturnType<typeof vi.fn>).mockReturnValue("active");
                s.notifyConnectionChanged();

                expect(s.getStatus().state).toBe("running");
                // Drain the macrotask queue so the chained setTimeout fires.
                await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
                expect(deps.runPipeline).toHaveBeenCalled();
                await s.stop();
            } finally {
                vi.useRealTimers();
            }
        });

        it("notifyConnectionChanged → running → waiting_for_setup on disconnect", async () => {
            vi.useFakeTimers();
            try {
                const creds = mockCredentials("active");
                const deps = createMockDeps({ credentials: creds });
                const s = new Scheduler(deps);
                s.setMaxListeners(20);
                await s.start();
                expect(s.getStatus().state).toBe("running");
                const callsBefore = (deps.runPipeline as ReturnType<typeof vi.fn>).mock.calls.length;

                // Flip credentials to expired and notify
                (creds.getStatus as ReturnType<typeof vi.fn>).mockReturnValue("expired");
                s.notifyConnectionChanged();

                expect(s.getStatus().state).toBe("waiting_for_setup");
                // Audit the disconnect reason
                expect(deps.audit.log).toHaveBeenCalledWith(
                    "system", "scheduler_waiting_for_setup", "scheduler",
                    expect.objectContaining({ reason: "disconnected" }),
                );
                // No further cycles should fire
                await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
                expect((deps.runPipeline as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
            } finally {
                vi.useRealTimers();
            }
        });
    });
});
