// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 1 — IPC Protocol Extension Tests
 *
 * Tests: 8 (comments_data, write_result, Core→Scraper commands,
 *        discriminated union dispatch)
 */

import { describe, it, expect } from "vitest";
import {
    IpcCommentsDataMessage,
    IpcWriteResultMessage,
    IpcScraperMessage,
} from "../../src/schemas/ipc_messages.js";
import {
    IpcScrapeCommentsCommand,
    IpcPostCommentCommand,
} from "../../src/engagement/ipc_commands.js";

// ── IpcCommentsDataMessage ────────────────────────────────────

describe("Shell 13 M1: IpcCommentsDataMessage", () => {
    // Test #1: valid payload with depth 0–2
    it("parses valid comments_data with depth 0–2", () => {
        const validPayload = {
            type: "comments_data",
            post_id: "tw_123",
            comments: [
                {
                    id: "c1",
                    author_handle: "user1",
                    author_display_name: "User 1",
                    author_verified: false,
                    text: "hello",
                    likes: 5,
                    created_at: "2026-03-31T00:00:00Z",
                    is_reply_to: null,
                    depth: 0,
                },
                {
                    id: "c2",
                    author_handle: "user2",
                    author_display_name: "User 2",
                    author_verified: true,
                    text: "reply",
                    likes: 2,
                    created_at: "2026-03-31T00:01:00Z",
                    is_reply_to: "c1",
                    depth: 1,
                },
                {
                    id: "c3",
                    author_handle: "user3",
                    author_display_name: "User 3",
                    author_verified: false,
                    text: "nested reply",
                    likes: 0,
                    created_at: "2026-03-31T00:02:00Z",
                    is_reply_to: "c2",
                    depth: 2,
                },
            ],
        };
        const result = IpcCommentsDataMessage.safeParse(validPayload);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.comments).toHaveLength(3);
            expect(result.data.post_id).toBe("tw_123");
        }
    });

    // Test #2: depth > 2 rejected
    it("rejects depth > 2", () => {
        const invalid = {
            type: "comments_data",
            post_id: "tw_123",
            comments: [
                {
                    id: "c1",
                    author_handle: "user1",
                    author_display_name: "User 1",
                    author_verified: false,
                    text: "hello",
                    likes: 5,
                    created_at: "2026-03-31T00:00:00Z",
                    is_reply_to: null,
                    depth: 3,
                },
            ],
        };
        const result = IpcCommentsDataMessage.safeParse(invalid);
        expect(result.success).toBe(false);
    });
});

// ── IpcWriteResultMessage ─────────────────────────────────────

describe("Shell 13 M1: IpcWriteResultMessage", () => {
    // Test #3: success response
    it("parses success write_result", () => {
        const successResult = {
            type: "write_result",
            outbound_id: 42,
            status: "success",
            platform: "twitter",
            comment_id: "tw_new_999",
            posted_at: "2026-03-31T10:00:00Z",
        };
        const result = IpcWriteResultMessage.safeParse(successResult);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.status).toBe("success");
            expect(result.data.comment_id).toBe("tw_new_999");
        }
    });

    // Test #4: failed response with error field
    it("parses failed write_result with error and retry_after", () => {
        const failedResult = {
            type: "write_result",
            outbound_id: 42,
            status: "failed",
            platform: "twitter",
            error: "RATE_LIMITED",
            retry_after_seconds: 300,
        };
        const result = IpcWriteResultMessage.safeParse(failedResult);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.error).toBe("RATE_LIMITED");
            expect(result.data.retry_after_seconds).toBe(300);
        }
    });
});

// ── Core→Scraper Command Schemas ──────────────────────────────

describe("Shell 13 M1: Core→Scraper commands", () => {
    // Test #5: IpcScrapeCommentsCommand validates
    it("IpcScrapeCommentsCommand validates valid payload", () => {
        const result = IpcScrapeCommentsCommand.safeParse({
            cmd: "scrape_comments",
            platform: "twitter",
            post_ids: ["tw_1", "tw_2"],
            max_per_post: 20,
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.post_ids).toHaveLength(2);
            expect(result.data.max_per_post).toBe(20);
        }
    });

    // Test #6: IpcPostCommentCommand requires text_hash length 64
    it("IpcPostCommentCommand rejects short text_hash and accepts 64-char", () => {
        const shortHash = IpcPostCommentCommand.safeParse({
            cmd: "post_comment",
            platform: "twitter",
            post_id: "tw_123",
            text: "Hello world",
            outbound_id: 1,
            text_hash: "abc123",
        });
        expect(shortHash.success).toBe(false);

        const validHash = IpcPostCommentCommand.safeParse({
            cmd: "post_comment",
            platform: "twitter",
            post_id: "tw_123",
            text: "Hello world",
            outbound_id: 1,
            text_hash: "a".repeat(64),
        });
        expect(validHash.success).toBe(true);
    });
});

// ── Discriminated Union Dispatch ──────────────────────────────

describe("Shell 13 M1: IpcScraperMessage union dispatch", () => {
    // Test #7: dispatches comments_data
    it("IpcScraperMessage dispatches comments_data", () => {
        const result = IpcScraperMessage.safeParse({
            type: "comments_data",
            post_id: "tw_123",
            comments: [],
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("comments_data");
        }
    });

    // Test #8: dispatches write_result
    it("IpcScraperMessage dispatches write_result", () => {
        const result = IpcScraperMessage.safeParse({
            type: "write_result",
            outbound_id: 1,
            status: "success",
            platform: "twitter",
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("write_result");
        }
    });
});
