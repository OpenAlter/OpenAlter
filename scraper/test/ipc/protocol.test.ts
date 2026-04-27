// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * IPC Protocol — Zod schema validation tests
 *
 * Verifies that scraper-side schemas produce output
 * compatible with Core's IpcScraperMessage.
 */

import { describe, it, expect } from "vitest";
import {
    CoreCommand,
    InjectCredentialsCmd,
    ScrapeFeedCmd,
    ScrapeCommentsCmd,
    StopCmd,
    DataMsg,
    ErrorMsg,
    HealthMsg,
    DoneMsg,
    CredentialExpiredMsg,
    CommentsMsg,
    ReadyMsg,
    CookiesMsg,
    ScraperMessage,
} from "../../src/ipc/protocol.js";

describe("CoreCommand schemas", () => {
    it("parses valid inject_credentials command", () => {
        const input = {
            cmd: "inject_credentials",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
            platform: "twitter",
            cookies: [{ name: "ct0", value: "abc", domain: ".twitter.com", path: "/" }],
            fingerprint: {
                user_agent: "Mozilla/5.0",
                viewport: { width: 1920, height: 1080 },
                timezone: "Europe/Prague",
                locale: "cs-CZ",
            },
        };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.cmd).toBe("inject_credentials");
        }
    });

    it("parses valid scrape_feed command", () => {
        const input = {
            cmd: "scrape_feed",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
            platform: "twitter",
            targets: [{ type: "home_feed" }],
            max_posts: 100,
        };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.cmd).toBe("scrape_feed");
        }
    });

    it("parses valid scrape_comments command", () => {
        const input = {
            cmd: "scrape_comments",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
            platform: "twitter",
            post_ids: ["tw-123456"],
            max_per_post: 20,
        };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(true);
    });

    it("parses valid stop command", () => {
        const input = {
            cmd: "stop",
            request_id: "550e8400-e29b-41d4-a716-446655440000",
        };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(true);
    });

    it("rejects invalid command type", () => {
        const input = { cmd: "unknown_command", request_id: "550e8400-e29b-41d4-a716-446655440000" };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(false);
    });

    it("rejects inject_credentials with invalid UUID", () => {
        const input = {
            cmd: "inject_credentials",
            request_id: "not-a-uuid",
            platform: "twitter",
            cookies: [],
            fingerprint: { user_agent: "test" },
        };
        const result = CoreCommand.safeParse(input);
        expect(result.success).toBe(false);
    });
});

describe("ScraperMessage schemas — Core alignment", () => {
    it("DataMsg has NO request_id (matching Core IpcDataMessage)", () => {
        const msg = {
            type: "data",
            post: {
                id: "tw-123",
                platform: "twitter",
                author: { handle: "@test", displayName: "Test User" },
                content: { text: "Hello world" },
                timestamps: {
                    created: "2026-04-06T12:00:00.000Z",
                    scraped: "2026-04-06T12:01:00.000Z",
                },
                raw_url: "https://twitter.com/test/status/123",
            },
        };
        const result = DataMsg.safeParse(msg);
        expect(result.success).toBe(true);

        // Verify NO request_id in schema
        const withRequestId = { ...msg, request_id: "uuid-here" };
        const parsed = DataMsg.safeParse(withRequestId);
        // Zod strips extra keys in non-strict mode — but we verify
        // the output doesn't contain request_id
        if (parsed.success) {
            expect("request_id" in parsed.data).toBe(false);
        }
    });

    it("ErrorMsg has NO request_id, NO recoverable (matching Core IpcErrorMessage)", () => {
        const msg = { type: "error", code: "AUTH_EXPIRED", message: "Session expired" };
        const result = ErrorMsg.safeParse(msg);
        expect(result.success).toBe(true);
        if (result.success) {
            expect("request_id" in result.data).toBe(false);
            expect("recoverable" in result.data).toBe(false);
        }
    });

    it("HealthMsg has NO memory_mb, NO pages_open (matching Core IpcHeartbeatMessage)", () => {
        const msg = { type: "heartbeat", ts: "2026-04-06T12:00:00.000Z" };
        const result = HealthMsg.safeParse(msg);
        expect(result.success).toBe(true);
        if (result.success) {
            expect("memory_mb" in result.data).toBe(false);
            expect("pages_open" in result.data).toBe(false);
        }
    });

    it("DoneMsg matches Core IpcDoneMessage", () => {
        const msg = {
            type: "done",
            stats: { postsScraped: 42, errorsEncountered: 1, durationMs: 60000 },
        };
        const result = DoneMsg.safeParse(msg);
        expect(result.success).toBe(true);
    });

    it("CredentialExpiredMsg matches Core IpcCredentialExpiredMessage", () => {
        const msg = { type: "credential_expired", credential_id: "twitter_session" };
        const result = CredentialExpiredMsg.safeParse(msg);
        expect(result.success).toBe(true);
    });

    it("CommentsMsg matches Core IpcCommentsDataMessage", () => {
        const msg = {
            type: "comments_data",
            post_id: "tw-123",
            comments: [{
                id: "tw-456",
                author_handle: "@commenter",
                author_display_name: "Commenter",
                author_verified: false,
                text: "Nice post!",
                likes: 5,
                created_at: "2026-04-06T12:00:00.000Z",
                is_reply_to: null,
                depth: 0,
            }],
        };
        const result = CommentsMsg.safeParse(msg);
        expect(result.success).toBe(true);
    });

    it("ScraperMessage discriminated union resolves all types", () => {
        const heartbeat = ScraperMessage.safeParse({
            type: "heartbeat",
            ts: "2026-04-06T12:00:00.000Z",
        });
        expect(heartbeat.success).toBe(true);

        const ready = ScraperMessage.safeParse({
            type: "ready",
            platform: "twitter",
        });
        expect(ready.success).toBe(true);

        const cookies = ScraperMessage.safeParse({
            type: "cookies",
            platform: "twitter",
            cookies: [{ name: "ct0", value: "abc", domain: ".twitter.com", path: "/" }],
        });
        expect(cookies.success).toBe(true);
    });
});
