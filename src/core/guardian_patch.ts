// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from "node:crypto";

import type { ConfigManager, ConfigUpdateResult } from "../config/manager.js";
import type {
    OperatorConfig,
    FiltersConfig,
    PlatformsConfig,
} from "../config/schemas.js";
import type { AuditLogger } from "../storage/audit_logger.js";

// ---------------------------------------------------------------------------
// Hardcoded whitelist (§6.1, §6.2)
// ---------------------------------------------------------------------------

/**
 * HARDCODED Guardian whitelist.
 * DO NOT make this configurable. See trust-boundaries.md §6.1:
 * "The whitelist is hardcoded in Core — not stored in config.
 *  If it were configurable, Guardian could modify its own whitelist."
 */
export const GUARDIAN_ALLOWED_PATHS: ReadonlySet<string> = new Set([
    "filters.layer1.muted_accounts",
    "filters.layer1.muted_keywords",
    "filters.layer2.categories.filter_out",
    "filters.layer2.categories.pass_through",
    "filters.layer3.interests",
    "filters.layer3.relevance_threshold",
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Caller identification */
export type PatchCaller = "guardian" | "dashboard" | "system";

/** PATCH request from Guardian or another caller */
export interface PatchRequest {
    caller: PatchCaller;
    file: "operator" | "filters" | "platforms";
    path: string; // dot notation path in config
    operation: PatchOperation;
}

/** Operation on a config value */
export type PatchOperation =
    | { type: "set"; value: unknown }
    | { type: "array_push"; value: unknown }
    | { type: "array_remove"; value: unknown }
    | { type: "merge"; value: Record<string, unknown> };

/** Result of PATCH processing */
export type PatchResult =
    | { status: "approved"; pendingId: string }
    | { status: "denied"; reason: string }
    | { status: "error"; reason: string };

/** Pending change awaiting operator approval */
export interface PendingChange {
    id: string;
    request: PatchRequest;
    createdAt: string; // ISO 8601
    status: "pending" | "approved" | "rejected";
}

// ---------------------------------------------------------------------------
// GuardianPatchHandler
// ---------------------------------------------------------------------------

export class GuardianPatchHandler {
    private readonly configManager: ConfigManager;
    private readonly audit: AuditLogger | null;
    private readonly pendingChanges: Map<string, PendingChange> = new Map();

    constructor(configManager: ConfigManager, audit?: AuditLogger) {
        this.configManager = configManager;
        this.audit = audit ?? null;
    }

    // -----------------------------------------------------------------------
    // 4. handlePatch() — main entry point
    // -----------------------------------------------------------------------

    async handlePatch(request: PatchRequest): Promise<PatchResult> {
        // 4a) Caller check — dashboard/system bypass whitelist
        if (request.caller === "dashboard" || request.caller === "system") {
            return this.applyDirectly(request);
        }

        // 4b) Whitelist validation (guardian only)
        const fullPath = `${request.file}.${request.path}`;

        if (!this.isPathAllowed(fullPath)) {
            // Shell 4 Module 3 — Point #2: Guardian PATCH denied (scope)
            this.audit?.log("guardian", "guardian_patch_denied", fullPath, {
                caller: request.caller,
                file: request.file,
                path: request.path,
                reason: `Guardian is not allowed to modify path: ${fullPath}`,
            });
            return {
                status: "denied",
                reason: `Guardian is not allowed to modify path: ${fullPath}`,
            };
        }

        // 4c) Queue for approval (§6.4)
        const pendingId = this.generateId();
        const pending: PendingChange = {
            id: pendingId,
            request,
            createdAt: new Date().toISOString(),
            status: "pending",
        };

        this.pendingChanges.set(pendingId, pending);

        return {
            status: "approved",
            pendingId,
        };
    }

    // -----------------------------------------------------------------------
    // 5. isPathAllowed() — whitelist check
    // -----------------------------------------------------------------------

    private isPathAllowed(fullPath: string): boolean {
        // Exact match
        if (GUARDIAN_ALLOWED_PATHS.has(fullPath)) return true;

        // Wildcard: "filters.layer3.interests" covers "filters.layer3.interests.ai_safety"
        for (const allowed of GUARDIAN_ALLOWED_PATHS) {
            if (fullPath.startsWith(allowed + ".")) return true;
        }

        return false;
    }

    // -----------------------------------------------------------------------
    // 6. approveChange() — operator approves
    // -----------------------------------------------------------------------

    async approveChange(pendingId: string): Promise<ConfigUpdateResult> {
        const pending = this.pendingChanges.get(pendingId);

        if (!pending) {
            return {
                success: false,
                error: `Pending change not found: ${pendingId}`,
            };
        }

        if (pending.status !== "pending") {
            return {
                success: false,
                error: `Change ${pendingId} has already been ${pending.status}`,
            };
        }

        // Apply via Config Manager
        const result = await this.applyPatch(pending.request);

        if (result.success) {
            pending.status = "approved";
            // Shell 4 Module 3 — Point #1: Config PATCH accepted
            this.audit?.log("operator", "config_patch_accepted", pending.request.path, {
                caller: pending.request.caller,
                file: pending.request.file,
                path: pending.request.path,
                operation_type: pending.request.operation.type,
                pendingId,
            });
        }

        return result;
    }

    // -----------------------------------------------------------------------
    // 7. rejectChange() — operator rejects
    // -----------------------------------------------------------------------

    rejectChange(pendingId: string): void {
        const pending = this.pendingChanges.get(pendingId);

        if (!pending) {
            throw new Error(`Pending change not found: ${pendingId}`);
        }

        pending.status = "rejected";
        // Shell 4 Module 3 — Point #1: Config PATCH rejected
        this.audit?.log("operator", "config_patch_rejected", pending.request.path, {
            caller: pending.request.caller,
            file: pending.request.file,
            path: pending.request.path,
            operation_type: pending.request.operation.type,
            pendingId,
        });
        // Keep in map for audit history
    }

    // -----------------------------------------------------------------------
    // 8. listPending() — list pending changes
    // -----------------------------------------------------------------------

    listPending(): PendingChange[] {
        return Array.from(this.pendingChanges.values())
            .filter((c) => c.status === "pending")
            .sort(
                (a, b) =>
                    new Date(a.createdAt).getTime() -
                    new Date(b.createdAt).getTime(),
            );
    }

    // -----------------------------------------------------------------------
    // 9. applyDirectly() — Dashboard/System bypass
    // -----------------------------------------------------------------------

    private async applyDirectly(request: PatchRequest): Promise<PatchResult> {
        const result = await this.applyPatch(request);

        if (result.success) {
            // Shell 4 Module 3 — Point #1: Config PATCH accepted (direct bypass)
            const actor = request.caller === "dashboard" ? "operator" : "system";
            this.audit?.log(actor, "config_patch_accepted", request.path, {
                caller: request.caller,
                file: request.file,
                path: request.path,
                operation_type: request.operation.type,
                direct: true,
            });
            return { status: "approved", pendingId: "direct" };
        }

        return {
            status: "error",
            reason: result.error,
        };
    }

    // -----------------------------------------------------------------------
    // Internal helpers
    // -----------------------------------------------------------------------

    private async applyPatch(
        request: PatchRequest,
    ): Promise<ConfigUpdateResult> {
        return this.configManager.update(request.file, (current) => {
            return this.applyOperation(
                current as Record<string, unknown>,
                request.path,
                request.operation,
            ) as OperatorConfig | FiltersConfig | PlatformsConfig;
        });
    }

    /**
     * Apply a PatchOperation to a config object at the given path.
     * Returns a new config with the operation applied (immutable).
     */
    private applyOperation(
        config: Record<string, unknown>,
        configPath: string,
        operation: PatchOperation,
    ): Record<string, unknown> {
        const result = structuredClone(config);

        // Navigate to parent + get key
        const segments = configPath.split(".");
        const key = segments.pop()!;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- navigating dynamic config shape
        let current: any = result;
        for (const segment of segments) {
            if (
                current[segment] === undefined ||
                current[segment] === null ||
                typeof current[segment] !== "object"
            ) {
                throw new Error(
                    `Path segment "${segment}" not found in config path "${configPath}"`,
                );
            }
            current = current[segment];
        }

        switch (operation.type) {
            case "set":
                current[key] = operation.value;
                break;
            case "array_push":
                if (!Array.isArray(current[key])) {
                    throw new Error(`${configPath} is not an array`);
                }
                current[key] = [...(current[key] as unknown[]), operation.value];
                break;
            case "array_remove":
                if (!Array.isArray(current[key])) {
                    throw new Error(`${configPath} is not an array`);
                }
                current[key] = (current[key] as unknown[]).filter(
                    (item: unknown) => item !== operation.value,
                );
                break;
            case "merge":
                if (
                    typeof current[key] !== "object" ||
                    current[key] === null ||
                    Array.isArray(current[key])
                ) {
                    throw new Error(`${configPath} is not an object`);
                }
                current[key] = {
                    ...(current[key] as Record<string, unknown>),
                    ...operation.value,
                };
                break;
        }

        return result;
    }

    private generateId(): string {
        return randomUUID();
    }
}
