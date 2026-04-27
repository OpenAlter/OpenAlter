// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Mock server shape-parity test.
 *
 * Guards that every mock endpoint emits the key-set the real server emits, so
 * an app built against the mock will not silently diverge from prod.
 *
 * If a real server route adds/removes a field, this test fails, the fixture
 * updates, and the docs samples update together — no drift.
 */

import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import {
    createMockApp,
    MOCK_TOKEN,
    MOCK_PAIR_CODE,
    MOCK_DEVICE_ID,
    MOCK_SCOPES,
} from "./app.js";

const { app, stop } = createMockApp({ feedVersionTickMs: 0 });
afterAll(() => stop());

const AUTH = { Authorization: `Bearer ${MOCK_TOKEN}` };

function expectKeys(obj: unknown, keys: readonly string[]) {
    expect(obj).toBeTypeOf("object");
    expect(obj).not.toBeNull();
    for (const k of keys) {
        expect(Object.prototype.hasOwnProperty.call(obj, k)).toBe(true);
    }
}

describe("mock mobile server — shape parity", () => {
    describe("GET /health", () => {
        it("returns ok envelope with status/version/uptime/timestamp", async () => {
            const res = await request(app).get("/health");
            expect(res.status).toBe(200);
            expectKeys(res.body, ["status", "version", "uptime", "timestamp"]);
            expect(res.body.status).toBe("ok");
        });
    });

    describe("POST /api/v1/pair", () => {
        it("returns token + deviceId + deviceName + scopes + expiresAt", async () => {
            const res = await request(app)
                .post("/api/v1/pair")
                .send({ code: MOCK_PAIR_CODE, device_name: "dev" });
            expect(res.status).toBe(200);
            expectKeys(res.body, ["token", "deviceId", "deviceName", "scopes", "expiresAt"]);
            expect(res.body.token).toBe(MOCK_TOKEN);
            expect(res.body.deviceId).toBe(MOCK_DEVICE_ID);
            expect(res.body.scopes).toEqual([...MOCK_SCOPES]);
        });

        it("400s on invalid code shape with VALIDATION_ERROR envelope", async () => {
            const res = await request(app)
                .post("/api/v1/pair")
                .send({ code: "abc", device_name: "dev" });
            expect(res.status).toBe(400);
            expectKeys(res.body, ["error", "message", "details"]);
            expect(res.body.error).toBe("VALIDATION_ERROR");
        });

        it("400s on invalid device_name", async () => {
            const res = await request(app)
                .post("/api/v1/pair")
                .send({ code: MOCK_PAIR_CODE, device_name: "" });
            expect(res.status).toBe(400);
            expect(res.body.error).toBe("VALIDATION_ERROR");
        });

        it("401s on wrong code", async () => {
            const res = await request(app)
                .post("/api/v1/pair")
                .send({ code: "000000", device_name: "dev" });
            expect(res.status).toBe(401);
            expect(res.body.error).toBe("UNAUTHORIZED");
        });
    });

    describe("GET /api/v1/mobile/ping", () => {
        it("returns the mobile ping envelope", async () => {
            const res = await request(app).get("/api/v1/mobile/ping").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, [
                "deviceId",
                "deviceName",
                "scopes",
                "serverTime",
                "feedVersion",
                "expiresAt",
                "rotationPending",
            ]);
            expect(typeof res.body.feedVersion).toBe("number");
            expect(typeof res.body.rotationPending).toBe("boolean");
        });

        it("401s without Bearer token", async () => {
            const res = await request(app).get("/api/v1/mobile/ping");
            expect(res.status).toBe(401);
            expect(res.body.error).toBe("UNAUTHORIZED");
        });
    });

    describe("GET /api/v1/mobile/feed_version", () => {
        it("returns { feedVersion }", async () => {
            const res = await request(app).get("/api/v1/mobile/feed_version").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, ["feedVersion"]);
            expect(typeof res.body.feedVersion).toBe("number");
        });
    });

    describe("GET /api/v1/feed (page/limit mode)", () => {
        it("returns data + pagination", async () => {
            const res = await request(app).get("/api/v1/feed").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, ["data", "pagination"]);
            expectKeys(res.body.pagination, ["page", "limit", "total", "totalPages"]);
            expect(Array.isArray(res.body.data)).toBe(true);
            if (res.body.data.length > 0) {
                expectKeys(res.body.data[0], [
                    "id",
                    "platform",
                    "author",
                    "content",
                    "contentLang",
                    "rawUrl",
                    "createdAt",
                    "scrapedAt",
                    "l2Category",
                    "l2Confidence",
                    "l3Relevance",
                    "l3Summary",
                    "finalStatus",
                    "feedback",
                    "disagreementFlag",
                    "hasDissentingView",
                ]);
                expectKeys(res.body.data[0].author, ["handle", "displayName"]);
            }
        });
    });

    describe("GET /api/v1/feed?since=N (cursor mode)", () => {
        it("returns items + feedVersion + hasMore + nextSince", async () => {
            const res = await request(app).get("/api/v1/feed?since=0").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, ["items", "feedVersion", "hasMore", "nextSince"]);
            expect(Array.isArray(res.body.items)).toBe(true);
            expect(typeof res.body.feedVersion).toBe("number");
            expect(typeof res.body.hasMore).toBe("boolean");
            expect(typeof res.body.nextSince).toBe("number");
        });

        it("400s on non-integer since", async () => {
            const res = await request(app).get("/api/v1/feed?since=abc").set(AUTH);
            expect(res.status).toBe(400);
            expect(res.body.error).toBe("VALIDATION_ERROR");
        });
    });

    describe("GET /api/v1/feed/:id (detail)", () => {
        it("returns data with list fields plus detail fields", async () => {
            const res = await request(app).get("/api/v1/feed/tw-abc").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, ["data"]);
            expectKeys(res.body.data, [
                "id",
                "platform",
                "author",
                "content",
                "rawUrl",
                "createdAt",
                "scrapedAt",
                "finalStatus",
                "l1Passed",
                "l1Reason",
                "l2Sentiment",
                "l3Reason",
                "mediaJson",
                "metricsLikes",
                "metricsReposts",
                "metricsReplies",
                "crossValidation",
                "dissentingView",
            ]);
            expect(res.body.data.id).toBe("tw-abc");
        });
    });

    describe("POST /api/v1/feed/:id/feedback", () => {
        it("returns 201 { data: { created, action } } on approve", async () => {
            const res = await request(app)
                .post("/api/v1/feed/tw-abc/feedback")
                .set(AUTH)
                .send({ action: "approve" });
            expect(res.status).toBe(201);
            expectKeys(res.body, ["data"]);
            expectKeys(res.body.data, ["created", "action"]);
            expect(res.body.data.action).toBe("approve");
        });

        it("accepts optional note ≤280 chars", async () => {
            const res = await request(app)
                .post("/api/v1/feed/tw-abc/feedback")
                .set(AUTH)
                .send({ action: "reject", note: "too much fluff" });
            expect(res.status).toBe(201);
        });

        it("400s on invalid action", async () => {
            const res = await request(app)
                .post("/api/v1/feed/tw-abc/feedback")
                .set(AUTH)
                .send({ action: "maybe" });
            expect(res.status).toBe(400);
            expect(res.body.error).toBe("VALIDATION_ERROR");
        });

        it("400s on note > 280 chars", async () => {
            const res = await request(app)
                .post("/api/v1/feed/tw-abc/feedback")
                .set(AUTH)
                .send({ action: "approve", note: "x".repeat(281) });
            expect(res.status).toBe(400);
        });
    });

    describe("GET /api/v1/quarantine", () => {
        it("returns data + pagination + stats", async () => {
            const res = await request(app).get("/api/v1/quarantine").set(AUTH);
            expect(res.status).toBe(200);
            expectKeys(res.body, ["data", "pagination", "stats"]);
            expectKeys(res.body.pagination, ["page", "per_page", "total", "total_pages"]);
            expectKeys(res.body.stats, ["total", "by_level", "by_reason", "rescued_count"]);
            if (res.body.data.length > 0) {
                expectKeys(res.body.data[0], [
                    "id",
                    "post_id",
                    "platform",
                    "author",
                    "content",
                    "rawUrl",
                    "filterLevel",
                    "rejectionReason",
                    "rejectionDetail",
                    "rescued",
                    "rescuedAt",
                    "createdAt",
                ]);
            }
        });
    });

    describe("POST /api/v1/quarantine/:id/rescue", () => {
        it("returns { data: { rescued, post_id, feedback_created } }", async () => {
            const res = await request(app).post("/api/v1/quarantine/42/rescue").set(AUTH).send({});
            expect(res.status).toBe(200);
            expectKeys(res.body, ["data"]);
            expectKeys(res.body.data, ["rescued", "post_id", "feedback_created"]);
            expect(res.body.data.rescued).toBe(true);
        });
    });

    describe("admin-path scope denial", () => {
        it("403s a mobile token on /api/v1/config with FORBIDDEN envelope", async () => {
            const res = await request(app).get("/api/v1/config").set(AUTH);
            expect(res.status).toBe(403);
            expect(res.body.error).toBe("FORBIDDEN");
        });
    });

    describe("404 fallback", () => {
        it("emits NOT_FOUND envelope on unknown route", async () => {
            const res = await request(app).get("/nope").set(AUTH);
            expect(res.status).toBe(404);
            expect(res.body.error).toBe("NOT_FOUND");
        });
    });
});
