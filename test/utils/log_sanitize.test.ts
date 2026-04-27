// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 15 — sanitizeForLog()
 */

import { describe, it, expect } from "vitest";
import { sanitizeForLog, tokenPrefixFromAuthorization } from "../../src/utils/log_sanitize.js";

describe("sanitizeForLog", () => {
    it("replaces Authorization Bearer with prefix-only marker", () => {
        const out = sanitizeForLog({
            authorization: "Bearer abcdef12XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
        });
        expect(out.authorization).toBe("Bearer abcdef12…");
        expect(JSON.stringify(out)).not.toContain("XXXXXXX");
    });

    it("redacts Cookie entirely", () => {
        const out = sanitizeForLog({ cookie: "session=SECRETVALUE" });
        expect(out.cookie).toBe("<redacted>");
    });

    it("redacts x-api-key", () => {
        const out = sanitizeForLog({ "x-api-key": "abc123" });
        expect(out["x-api-key"]).toBe("<redacted>");
    });

    it("case-insensitive match on header name", () => {
        const out = sanitizeForLog({ Authorization: "Bearer longtokenlongtokenlongtoken" });
        expect(out.Authorization).toBe("Bearer longtoke…");
    });

    it("passes non-sensitive headers through unchanged", () => {
        const out = sanitizeForLog({ "user-agent": "curl/8.0", accept: "*/*" });
        expect(out["user-agent"]).toBe("curl/8.0");
        expect(out.accept).toBe("*/*");
    });

    it("undefined headers → empty object", () => {
        expect(sanitizeForLog(undefined)).toEqual({});
        expect(sanitizeForLog(null)).toEqual({});
    });

    it("non-Bearer Authorization redacts generically (no leak)", () => {
        const out = sanitizeForLog({ authorization: "Basic dXNlcjpwYXNz" });
        expect(out.authorization).toBe("<redacted>");
    });

    it("tokenPrefixFromAuthorization returns first 8 chars of bearer", () => {
        expect(tokenPrefixFromAuthorization("Bearer abcdef1234567890")).toBe("abcdef12");
        expect(tokenPrefixFromAuthorization("Basic xyz")).toBeNull();
        expect(tokenPrefixFromAuthorization(undefined)).toBeNull();
    });
});
