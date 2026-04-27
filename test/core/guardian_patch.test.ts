// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { stringify as yamlStringify } from "yaml";

import { ConfigManager } from "../../src/config/manager.js";
import {
    GuardianPatchHandler,
    GUARDIAN_ALLOWED_PATHS,
} from "../../src/core/guardian_patch.js";
import type {
    PatchRequest,
    PatchResult,
} from "../../src/core/guardian_patch.js";
import {
    DEFAULT_OPERATOR_CONFIG,
    DEFAULT_FILTERS_CONFIG,
    DEFAULT_PLATFORMS_CONFIG,
} from "../../src/config/defaults.js";
import type { FiltersConfig } from "../../src/config/schemas.js";

// ---------------------------------------------------------------------------
// Test helper — create temp config dir with defaults
// ---------------------------------------------------------------------------

async function createTestConfigDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-guardian-"));
    await fs.mkdir(path.join(dir, "history"));
    await fs.writeFile(
        path.join(dir, "operator.yaml"),
        yamlStringify(DEFAULT_OPERATOR_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "filters.yaml"),
        yamlStringify(DEFAULT_FILTERS_CONFIG),
    );
    await fs.writeFile(
        path.join(dir, "platforms.yaml"),
        yamlStringify(DEFAULT_PLATFORMS_CONFIG),
    );
    return dir;
}

async function createTestHandler(): Promise<{
    handler: GuardianPatchHandler;
    configManager: ConfigManager;
    configDir: string;
}> {
    const configDir = await createTestConfigDir();
    const configManager = new ConfigManager(configDir);
    await configManager.loadAll();
    const handler = new GuardianPatchHandler(configManager);
    return { handler, configManager, configDir };
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let handler: GuardianPatchHandler;
let configManager: ConfigManager;
let configDir: string;

beforeEach(async () => {
    const ctx = await createTestHandler();
    handler = ctx.handler;
    configManager = ctx.configManager;
    configDir = ctx.configDir;
});

afterEach(async () => {
    await fs.rm(configDir, { recursive: true, force: true });
});

// ============================================================================
// Whitelist enforcement — allowed paths (§6.1, §6.2)
// ============================================================================
describe("Guardian whitelist — allowed paths", () => {
    it("allows muted_accounts push", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_accounts",
            operation: { type: "array_push", value: "@spammer" },
        });
        expect(result.status).toBe("approved");
        expect((result as { pendingId: string }).pendingId).toBeDefined();
    });

    it("allows muted_keywords push", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "crypto" },
        });
        expect(result.status).toBe("approved");
    });

    it("allows filter_out category push", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer2.categories.filter_out",
            operation: { type: "array_push", value: "spam" },
        });
        expect(result.status).toBe("approved");
    });

    it("allows pass_through category push", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer2.categories.pass_through",
            operation: { type: "array_push", value: "breaking" },
        });
        expect(result.status).toBe("approved");
    });

    it("allows set relevance_threshold", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.relevance_threshold",
            operation: { type: "set", value: 0.5 },
        });
        expect(result.status).toBe("approved");
    });

    it("allows merge interests", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.interests",
            operation: {
                type: "merge",
                value: {
                    ai_safety: { description: "AI safety research", weight: 0.8 },
                },
            },
        });
        expect(result.status).toBe("approved");
    });

    it("allows modify interest sub-key (prefix match)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.interests.ai_safety",
            operation: {
                type: "set",
                value: { description: "AI safety", weight: 0.9 },
            },
        });
        expect(result.status).toBe("approved");
    });

    it("allows deep interest sub-key (deep prefix match)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.interests.ai_safety.weight",
            operation: { type: "set", value: 0.9 },
        });
        expect(result.status).toBe("approved");
    });
});

// ============================================================================
// Whitelist enforcement — denied paths (SI-04, SI-05)
// ============================================================================
describe("Guardian whitelist — denied paths", () => {
    it("denies security config (SI-04)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "hybrid" },
        });
        expect(result.status).toBe("denied");
    });

    it("denies models config", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "models.l2",
            operation: { type: "set", value: "evil-model" },
        });
        expect(result.status).toBe("denied");
    });

    it("denies dashboard config", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "dashboard.port",
            operation: { type: "set", value: 9999 },
        });
        expect(result.status).toBe("denied");
    });

    it("denies dashboard bind_address (SI-04)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "dashboard.bind_address",
            operation: { type: "set", value: "0.0.0.0" },
        });
        expect(result.status).toBe("denied");
    });

    it("denies platform auth (SI-05)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "platforms",
            path: "twitter.auth.session_cookie",
            operation: { type: "set", value: "stolen_cookie" },
        });
        expect(result.status).toBe("denied");
    });

    it("denies platform proxy (SI-05)", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "platforms",
            path: "twitter.proxy.url",
            operation: { type: "set", value: "http://evil.proxy:8080" },
        });
        expect(result.status).toBe("denied");
    });

    it("denies operator.security root", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "security",
            operation: { type: "set", value: {} },
        });
        expect(result.status).toBe("denied");
    });

    it("denies platforms.twitter.auth root", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "platforms",
            path: "twitter.auth",
            operation: { type: "set", value: {} },
        });
        expect(result.status).toBe("denied");
    });

    it("denies nonexistent path", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer99.fake",
            operation: { type: "set", value: "anything" },
        });
        expect(result.status).toBe("denied");
    });
});

// ============================================================================
// Whitelist completeness
// ============================================================================
describe("Guardian whitelist — completeness", () => {
    it("has exactly 6 paths", () => {
        expect(GUARDIAN_ALLOWED_PATHS.size).toBe(6);
    });

    it("contains all 6 paths from §6.2", () => {
        const expected = [
            "filters.layer1.muted_accounts",
            "filters.layer1.muted_keywords",
            "filters.layer2.categories.filter_out",
            "filters.layer2.categories.pass_through",
            "filters.layer3.interests",
            "filters.layer3.relevance_threshold",
        ];
        for (const p of expected) {
            expect(GUARDIAN_ALLOWED_PATHS.has(p)).toBe(true);
        }
    });
});

// ============================================================================
// Caller bypass
// ============================================================================
describe("Caller bypass", () => {
    it("dashboard bypasses whitelist", async () => {
        const result = await handler.handlePatch({
            caller: "dashboard",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "local_only" },
        });
        // Not denied — directly applied
        expect(result.status).not.toBe("denied");
    });

    it("system bypasses whitelist", async () => {
        const result = await handler.handlePatch({
            caller: "system",
            file: "operator",
            path: "models.l2",
            operation: { type: "set", value: "gpt-4o-mini" },
        });
        expect(result.status).not.toBe("denied");
    });

    it("dashboard still goes through Zod validation", async () => {
        const result = await handler.handlePatch({
            caller: "dashboard",
            file: "operator",
            path: "dashboard.port",
            operation: { type: "set", value: 80 }, // Privileged port — Zod rejects
        });
        expect(result.status).toBe("error");
    });
});

// ============================================================================
// Approval flow (§6.4)
// ============================================================================
describe("Approval flow", () => {
    it("guardian PATCH is pending (config unchanged)", async () => {
        const filtersBefore = configManager.getFiltersConfig();

        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        expect(result.status).toBe("approved");
        // Config NOT changed yet
        const filtersAfter = configManager.getFiltersConfig();
        expect(filtersAfter.layer1.muted_keywords).toEqual(
            filtersBefore.layer1.muted_keywords,
        );
    });

    it("listPending returns pending changes", async () => {
        await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        const pending = handler.listPending();
        expect(pending).toHaveLength(1);
        expect(pending[0].status).toBe("pending");
    });

    it("approveChange applies the change", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(true);

        // Config now changed
        const filters = configManager.getFiltersConfig();
        expect(filters.layer1.muted_keywords).toContain("spam");
    });

    it("rejectChange keeps config unchanged", async () => {
        const filtersBefore = configManager.getFiltersConfig();

        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        handler.rejectChange(pendingId);

        const filtersAfter = configManager.getFiltersConfig();
        expect(filtersAfter.layer1.muted_keywords).toEqual(
            filtersBefore.layer1.muted_keywords,
        );
    });

    it("approve non-existent pendingId → error", async () => {
        const result = await handler.approveChange("fake-id");
        expect(result.success).toBe(false);
    });

    it("double approve → second call error", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);
        const secondResult = await handler.approveChange(pendingId);
        expect(secondResult.success).toBe(false);
    });

    it("pending not listed after approve", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "spam" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);

        const pending = handler.listPending();
        expect(pending).toHaveLength(0);
    });

    it("multiple pending changes", async () => {
        for (let i = 0; i < 3; i++) {
            await handler.handlePatch({
                caller: "guardian",
                file: "filters",
                path: "layer1.muted_keywords",
                operation: { type: "array_push", value: `word-${i}` },
            });
        }

        const pending = handler.listPending();
        expect(pending).toHaveLength(3);
    });
});

// ============================================================================
// PatchOperation tests
// ============================================================================
describe("PatchOperation", () => {
    it("set operation", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.relevance_threshold",
            operation: { type: "set", value: 0.7 },
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);

        const filters = configManager.getFiltersConfig();
        expect(filters.layer3.relevance_threshold).toBe(0.7);
    });

    it("array_push operation", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_accounts",
            operation: { type: "array_push", value: "@spammer" },
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);

        const filters = configManager.getFiltersConfig();
        expect(filters.layer1.muted_accounts).toContain("@spammer");
    });

    it("array_remove operation", async () => {
        // First push
        const r1 = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_accounts",
            operation: { type: "array_push", value: "@spammer" },
        });
        await handler.approveChange(
            (r1 as { pendingId: string }).pendingId,
        );

        // Then remove
        const r2 = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_accounts",
            operation: { type: "array_remove", value: "@spammer" },
        });
        await handler.approveChange(
            (r2 as { pendingId: string }).pendingId,
        );

        const filters = configManager.getFiltersConfig();
        expect(filters.layer1.muted_accounts).not.toContain("@spammer");
    });

    it("merge interests operation", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.interests",
            operation: {
                type: "merge",
                value: {
                    ai_safety: { description: "AI safety research", weight: 0.8 },
                },
            },
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);

        const filters = configManager.getFiltersConfig();
        expect(filters.layer3.interests).toHaveProperty("ai_safety");
    });

    it("array_push on non-array → error", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.relevance_threshold",
            operation: { type: "array_push", value: "oops" },
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(false);
    });

    it("merge on non-object (array) → error", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_accounts",
            operation: { type: "merge", value: { foo: "bar" } },
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(false);
    });

    it("set with Zod-invalid value → error from Config Manager", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer3.relevance_threshold",
            operation: { type: "set", value: 5.0 }, // max 1
        });
        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(false);
    });
});

// ============================================================================
// Audit trail
// ============================================================================
describe("Audit trail", () => {
    it("denied PATCH reason contains path info", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "hybrid" },
        });
        expect(result.status).toBe("denied");
        expect((result as { reason: string }).reason).toContain(
            "operator.security.network_mode",
        );
    });

    it("PendingChange has valid ISO 8601 timestamp", async () => {
        await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "test" },
        });

        const pending = handler.listPending();
        expect(pending[0].createdAt).toMatch(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
        );
    });

    it("PendingChange status tracks changes", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "test" },
        });

        let pending = handler.listPending();
        expect(pending[0].status).toBe("pending");

        const pendingId = (result as { pendingId: string }).pendingId;
        await handler.approveChange(pendingId);

        // After approve, no longer in listPending
        pending = handler.listPending();
        expect(pending).toHaveLength(0);
    });
});

// ============================================================================
// Integration tests
// ============================================================================
describe("End-to-end integration", () => {
    it("Guardian proposes → operator approves → config on disk updated", async () => {
        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "propaganda" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        const approveResult = await handler.approveChange(pendingId);
        expect(approveResult.success).toBe(true);

        // Verify in-memory
        const filters = configManager.getFiltersConfig();
        expect(filters.layer1.muted_keywords).toContain("propaganda");

        // Verify on disk
        const diskContent = await fs.readFile(
            path.join(configDir, "filters.yaml"),
            "utf-8",
        );
        expect(diskContent).toContain("propaganda");
    });

    it("Guardian proposes → operator rejects → config on disk unchanged", async () => {
        const diskBefore = await fs.readFile(
            path.join(configDir, "filters.yaml"),
            "utf-8",
        );

        const result = await handler.handlePatch({
            caller: "guardian",
            file: "filters",
            path: "layer1.muted_keywords",
            operation: { type: "array_push", value: "rejected_word" },
        });

        const pendingId = (result as { pendingId: string }).pendingId;
        handler.rejectChange(pendingId);

        const diskAfter = await fs.readFile(
            path.join(configDir, "filters.yaml"),
            "utf-8",
        );
        expect(diskAfter).toBe(diskBefore);
    });

    it("Dashboard changes security config directly", async () => {
        const result = await handler.handlePatch({
            caller: "dashboard",
            file: "operator",
            path: "security.network_mode",
            operation: { type: "set", value: "local_only" },
        });

        expect(result.status).toBe("approved");
        expect((result as { pendingId: string }).pendingId).toBe("direct");
    });
});
