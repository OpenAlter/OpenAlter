// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import {
    IpcScraperMessage,
    IpcDataMessage,
    IpcErrorMessage,
    IpcHeartbeatMessage,
    IpcDoneMessage,
} from "../../src/schemas/ipc_messages.js";

// --- Helpers ---

function validPost() {
    return {
        id: "1234567890",
        platform: "twitter" as const,
        author: { handle: "testuser" },
        content: { text: "Hello world" },
        timestamps: {
            created: "2026-02-17T10:00:00Z",
            scraped: "2026-02-17T10:01:00Z",
        },
        raw_url: "https://twitter.com/testuser/status/1234567890",
    };
}

// ==========================================================================
// Individual message schemas
// ==========================================================================
describe("IPC message schemas — individual", () => {
    it("accepts valid data message", () => {
        const result = IpcDataMessage.safeParse({
            type: "data",
            post: validPost(),
        });
        expect(result.success).toBe(true);
    });

    it("accepts valid error message", () => {
        const result = IpcErrorMessage.safeParse({
            type: "error",
            code: "TIMEOUT",
            message: "Scraping timed out after 30s",
        });
        expect(result.success).toBe(true);
    });

    it("accepts valid heartbeat message", () => {
        const result = IpcHeartbeatMessage.safeParse({
            type: "heartbeat",
            ts: "2026-02-17T10:00:30Z",
        });
        expect(result.success).toBe(true);
    });

    it("accepts valid done message", () => {
        const result = IpcDoneMessage.safeParse({
            type: "done",
            stats: {
                postsScraped: 42,
                errorsEncountered: 2,
                durationMs: 15000,
            },
        });
        expect(result.success).toBe(true);
    });
});

// ==========================================================================
// Discriminated union
// ==========================================================================
describe("IpcScraperMessage — discriminated union", () => {
    it("dispatches data message correctly", () => {
        const result = IpcScraperMessage.safeParse({
            type: "data",
            post: validPost(),
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("data");
        }
    });

    it("dispatches error message correctly", () => {
        const result = IpcScraperMessage.safeParse({
            type: "error",
            code: "DOM_CHANGED",
            message: "Expected element not found",
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("error");
        }
    });

    it("dispatches heartbeat message correctly", () => {
        const result = IpcScraperMessage.safeParse({
            type: "heartbeat",
            ts: "2026-02-17T10:00:30Z",
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("heartbeat");
        }
    });

    it("dispatches done message correctly", () => {
        const result = IpcScraperMessage.safeParse({
            type: "done",
            stats: { postsScraped: 10, errorsEncountered: 0, durationMs: 5000 },
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.type).toBe("done");
        }
    });

    it("rejects unknown message type", () => {
        const result = IpcScraperMessage.safeParse({
            type: "unknown",
            data: {},
        });
        expect(result.success).toBe(false);
    });

    it("rejects data message with invalid post (nested Zod error)", () => {
        const result = IpcScraperMessage.safeParse({
            type: "data",
            post: {},
        });
        expect(result.success).toBe(false);
        if (!result.success) {
            // Should contain nested errors from NormalizedPostSchema
            expect(result.error.issues.length).toBeGreaterThan(0);
        }
    });

    it("rejects error message with empty code", () => {
        const result = IpcErrorMessage.safeParse({
            type: "error",
            code: "",
            message: "Something went wrong",
        });
        expect(result.success).toBe(false);
    });

    it("rejects heartbeat with invalid timestamp", () => {
        const result = IpcHeartbeatMessage.safeParse({
            type: "heartbeat",
            ts: "not-a-timestamp",
        });
        expect(result.success).toBe(false);
    });

    it("rejects done message with negative stats", () => {
        const result = IpcDoneMessage.safeParse({
            type: "done",
            stats: { postsScraped: -1, errorsEncountered: 0, durationMs: 5000 },
        });
        expect(result.success).toBe(false);
    });
});
