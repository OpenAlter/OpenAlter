// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell Scraper — Scrape Session Orchestrator
 *
 * Manages the full scraping lifecycle:
 * 1. inject_credentials → launch browser with cookies + fingerprint
 * 2. scrape_feed → for each target: navigate → scroll → intercept → send
 * 3. scrape_comments → navigate to tweet detail → intercept comments
 * 4. stop → graceful shutdown
 *
 * REVIEW FIX #3: Full adapter orchestration flow.
 */

import type { Page, BrowserContext } from "playwright";
import type { IpcHandler } from "./ipc/handler.js";
import type { CoreCommand } from "./ipc/protocol.js";
import { BrowserManager } from "./browser/manager.js";
import { resolveFingerprint } from "./browser/fingerprint.js";
import { TwitterAdapter } from "./adapters/twitter/adapter.js";
import { HumanScroller } from "./human/scroller.js";
import { randomDelay } from "./human/timing.js";
import type { ScrollConfig, ScrapeTarget } from "./types/config.js";
import { ScrollConfigSchema } from "./types/config.js";
import type { ScraperNormalizedPost, NormalizedComment } from "./types/post.js";
import type { DataCallback } from "./adapters/interface.js";

const SETTLE_DELAY_MS = 3000; // wait for initial GraphQL after navigation

export interface ScrapeSessionStats {
    postsScraped: number;
    commentsScraped: number;
    errorsEncountered: number;
}

export class ScrapeSession {
    private readonly ipc: IpcHandler;
    private readonly browserManager: BrowserManager;
    private readonly adapter: TwitterAdapter;

    private page: Page | null = null;
    private context: BrowserContext | null = null;
    private scroller: HumanScroller | null = null;

    private stopped = false;
    private credentialsInjected = false;

    readonly stats: ScrapeSessionStats = {
        postsScraped: 0,
        commentsScraped: 0,
        errorsEncountered: 0,
    };

    constructor(ipc: IpcHandler) {
        this.ipc = ipc;
        this.browserManager = new BrowserManager();
        this.adapter = new TwitterAdapter();
    }

    /**
     * Handle inject_credentials command:
     * Launch headless browser with cookies + fingerprint + setup interceptor.
     */
    async handleInjectCredentials(cmd: Extract<CoreCommand, { cmd: "inject_credentials" }>): Promise<void> {
        if (this.credentialsInjected) {
            // Already injected — close and relaunch
            await this.browserManager.close();
        }

        const fingerprint = resolveFingerprint(cmd.fingerprint);

        const { page, context } = await this.browserManager.launch({
            headless: true,
            fingerprint,
            cookies: cmd.cookies,
        });

        this.page = page;
        this.context = context;
        this.credentialsInjected = true;

        // Wire interceptor (dedup set shared across all targets)
        const onData: DataCallback = {
            onPost: (post: ScraperNormalizedPost) => {
                this.stats.postsScraped++;
                this.ipc.send({ type: "data", post });
            },
            onComments: (postId: string, comments: NormalizedComment[]) => {
                this.stats.commentsScraped += comments.length;
                this.ipc.send({
                    type: "comments_data",
                    post_id: postId,
                    comments,
                });
            },
        };

        this.adapter.setupInterceptors(page, onData);
    }

    /**
     * Handle scrape_feed command:
     * For each target: navigate → wait → scroll → intercept → cooldown.
     */
    async handleScrapeFeed(cmd: Extract<CoreCommand, { cmd: "scrape_feed" }>): Promise<void> {
        if (!this.page || !this.credentialsInjected) {
            this.ipc.send({
                type: "error",
                code: "NO_CREDENTIALS",
                message: "inject_credentials must be called before scrape_feed",
            });
            return;
        }

        // Merge scroll config from command with defaults
        const scrollConfig: ScrollConfig = cmd.scroll_config
            ? ScrollConfigSchema.parse(cmd.scroll_config)
            : this.adapter.getScrollConfig();

        for (let i = 0; i < cmd.targets.length; i++) {
            if (this.stopped) break;

            const target = cmd.targets[i]!;

            try {
                await this.scrapeTarget(target, scrollConfig, cmd.max_posts);
            } catch (err) {
                this.stats.errorsEncountered++;
                this.ipc.send({
                    type: "error",
                    code: "SCRAPE_ERROR",
                    message: `Failed to scrape target ${target.type}: ${String(err)}`,
                });
            }

            // Check auth after each target
            if (this.page) {
                const authExpired = await this.adapter.detectAuthExpired(this.page);
                if (authExpired) {
                    this.ipc.send({
                        type: "credential_expired",
                        credential_id: "twitter_default",
                    });
                    break;
                }
            }

            // Cooldown between targets (except after the last one)
            if (i < cmd.targets.length - 1 && !this.stopped) {
                await randomDelay(
                    scrollConfig.cooldown_between_targets_ms_min,
                    scrollConfig.cooldown_between_targets_ms_max,
                );
            }
        }
    }

    /**
     * Handle scrape_comments command:
     * Navigate to each tweet detail page and intercept comment threads.
     */
    async handleScrapeComments(cmd: Extract<CoreCommand, { cmd: "scrape_comments" }>): Promise<void> {
        if (!this.page || !this.credentialsInjected) {
            this.ipc.send({
                type: "error",
                code: "NO_CREDENTIALS",
                message: "inject_credentials must be called before scrape_comments",
            });
            return;
        }

        const scrollConfig = this.adapter.getScrollConfig();

        for (const postId of cmd.post_ids) {
            if (this.stopped) break;

            try {
                // Navigate to tweet detail
                const tweetId = postId.replace("tw-", "");
                await this.page.goto(
                    `https://twitter.com/i/status/${tweetId}`,
                    { waitUntil: "domcontentloaded" },
                );

                // Wait for initial GraphQL (TweetDetail) to fire
                await new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS));

                // Short scroll to load more replies
                this.scroller = new HumanScroller(this.page, {
                    ...scrollConfig,
                    max_scrolls_per_session: Math.min(cmd.max_per_post, 10),
                    max_session_duration_ms: 60_000,
                });

                await this.scroller.scrollLoop(() => {});

            } catch (err) {
                this.stats.errorsEncountered++;
                this.ipc.send({
                    type: "error",
                    code: "COMMENT_SCRAPE_ERROR",
                    message: `Failed to scrape comments for ${postId}: ${String(err)}`,
                });
            }

            // Brief cooldown between posts
            if (!this.stopped) {
                await randomDelay(3000, 8000);
            }
        }
    }

    /**
     * Graceful stop — interrupts any active scroll loop.
     */
    stop(): void {
        this.stopped = true;
        if (this.scroller) {
            this.scroller.stop();
        }
    }

    /**
     * Close browser and release resources.
     */
    async close(): Promise<void> {
        this.stop();
        await this.browserManager.close();
        this.page = null;
        this.context = null;
    }

    // ─── Private ──────────────────────────────────────────

    /**
     * Scrape a single target:
     * 1. Navigate to target URL
     * 2. Wait 3s for initial GraphQL responses
     * 3. Scroll loop (human simulation)
     * 4. Scroll loop data is intercepted by the page.on('response') handler
     */
    private async scrapeTarget(
        target: ScrapeTarget,
        scrollConfig: ScrollConfig,
        _maxPosts: number,
    ): Promise<void> {
        if (!this.page) return;

        // 1. Navigate
        await this.adapter.navigateToTarget(this.page, target);

        // 2. Wait for initial GraphQL responses to fire
        await new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY_MS));

        // 3. Scroll with human timing
        this.scroller = new HumanScroller(this.page, scrollConfig);

        const result = await this.scroller.scrollLoop(() => {
            // Each scroll may trigger GraphQL responses
            // which are captured by the interceptor (setupGraphQLInterceptor)
        });

        this.scroller = null;

        // Log scrape result (debug — not sent to Core)
        process.stderr.write(
            `[scraper] Target ${target.type}: ${result.scrollCount} scrolls in ${result.durationMs}ms\n`,
        );
    }
}
