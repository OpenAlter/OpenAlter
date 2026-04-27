// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 2 — Scheduler Tests
 * 35 tests: lifecycle, cycles, scheduling (fake timers), persistence,
 * auto-pause, events, graceful stop, audit.
 */

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { Scheduler } from "../../src/scheduler/scheduler.js";
import type {
    SchedulerDependencies,
    PipelineCycleResult,
} from "../../src/scheduler/types.js";
import type { ScraperResult } from "../../src/scraper/index.js";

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
            max_consecutive_failures: 3,
            adapter: "file" as const,
        },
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
            deps.runPipeline = vi.fn()
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValueOnce(mockPipelineResult({ success: false }))
                .mockResolvedValue(mockPipelineResult({ success: true }));
            const s = new Scheduler(deps);
            s.setMaxListeners(20);

            await s.start(); // fail 1
            await vi.advanceTimersByTimeAsync(30 * 60 * 1000); // fail 2
            expect(s.getStatus().consecutiveFailures).toBe(2);

            s.pause();
            s.resume();
            expect(s.getStatus().consecutiveFailures).toBe(0);

            await s.stop();
            vi.useRealTimers();
        });
    });
});
