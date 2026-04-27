// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 4 — Queue Manager
 *
 * Manages the outbound_queue lifecycle: approve, edit, discard, kill switch.
 * Enforces: W1 (queueing), W2 (rate limit), W3 (hash integrity),
 *           W5 (atomic audit), W6 (filter rerun), W7 (kill switch).
 */

import { createHash } from 'node:crypto';
import type { DatabaseManager, OutboundQueueRow } from '../storage/database.js';
import type { AuditLogger } from '../storage/audit_logger.js';
import type { EngagementConfig } from '../config/schemas.js';
import type { IpcPostCommentCommand } from './ipc_commands.js';
import type { IpcWriteResultMessage } from '../schemas/ipc_messages.js';
import type { OutboundFilterResult } from '../outbound/types.js';
import { runOutboundFilter } from '../outbound/filter.js';
import type { OllamaClient } from '../llm/ollama_client.js';

// ── Public types ──────────────────────────────────────────────

export type OutboundQueueEntry = OutboundQueueRow;

export interface OutboundStatus {
    enabled: boolean;
    daily_count: number;
    daily_limit: number;
    kill_switch_active: boolean;
}

export interface ApproveResult {
    success: boolean;
    comment_id?: string;
    error?: string;
}

export interface EditResult {
    success: boolean;
    filter_report: OutboundFilterResult;
    boundary_blocked: boolean;
    updated_text: string;
}

export interface KillSwitchResult {
    discarded_count: number;
}

// ── Error classes ─────────────────────────────────────────────

export class RateLimitError extends Error {
    constructor(daily_count: number, daily_limit: number) {
        super(`Rate limit exceeded: ${daily_count}/${daily_limit} today`);
        this.name = 'RateLimitError';
    }
}

export class HashMismatchError extends Error {
    constructor() {
        super('Text hash mismatch — entry was modified after loading');
        this.name = 'HashMismatchError';
    }
}

export class EngagementDisabledError extends Error {
    constructor(reason: string) {
        super(`Engagement disabled: ${reason}`);
        this.name = 'EngagementDisabledError';
    }
}

export class NoActiveSessionError extends Error {
    constructor() {
        super('No active scraper session. Start a scraping cycle first.');
        this.name = 'NoActiveSessionError';
    }
}

// ── Helper ────────────────────────────────────────────────────

/**
 * Compute SHA-256 hash of text for W3 integrity check.
 */
export function computeTextHash(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ── QueueManager deps ─────────────────────────────────────────

export interface QueueManagerDeps {
    db: DatabaseManager;
    auditLogger: AuditLogger;
    outboundFilter: {
        operatorIdentity: { name?: string; email?: string };
        ethicalBoundaries: string[];
        ollama: OllamaClient | null;
    };
    /**
     * Send post_comment IPC command to active scraper session.
     * Undefined → no active session → approve() throws NoActiveSessionError.
     */
    sendWriteCommand?: (cmd: IpcPostCommentCommand) => void;
    /**
     * Register callback to receive write_result IPC response.
     * QueueManager uses this to resolve the approve() Promise.
     */
    onWriteResult?: (handler: (result: IpcWriteResultMessage) => void) => void;
}

// ── QueueManager interface ────────────────────────────────────

export interface QueueManager {
    getPending(): OutboundQueueEntry[];
    getHistory(): OutboundQueueEntry[];
    getStatus(): OutboundStatus;
    approve(id: number, textHash: string): Promise<ApproveResult>;
    edit(id: number, newText: string): Promise<EditResult>;
    discard(id: number): Promise<void>;
    killSwitch(): Promise<KillSwitchResult>;
}

// ── Factory ───────────────────────────────────────────────────

export function createQueueManager(
    engagementConfig: EngagementConfig,
    deps: QueueManagerDeps,
): QueueManager {
    let killSwitchActive = false;

    // Write result handlers (matched by outbound_id)
    const writeResultHandlers = new Map<number, (result: IpcWriteResultMessage) => void>();

    // Register global write_result listener
    deps.onWriteResult?.((result) => {
        const handler = writeResultHandlers.get(result.outbound_id);
        if (handler) {
            writeResultHandlers.delete(result.outbound_id);
            handler(result);
        }
    });

    return {
        getPending(): OutboundQueueEntry[] {
            return deps.db.getPendingOutbound();
        },

        getHistory(): OutboundQueueEntry[] {
            return deps.db.getOutboundHistory(7);
        },

        getStatus(): OutboundStatus {
            return {
                enabled: engagementConfig.enabled && !killSwitchActive,
                daily_count: deps.db.getDailyOutboundCount(),
                daily_limit: engagementConfig.max_daily,
                kill_switch_active: killSwitchActive,
            };
        },

        async approve(id: number, textHash: string): Promise<ApproveResult> {
            // 1. W3 hash check
            const entry = deps.db.getOutboundEntry(id);
            if (!entry) throw new Error('Entry not found');
            const currentText = entry.final_text ?? entry.proposed_text;
            if (computeTextHash(currentText) !== textHash) {
                throw new HashMismatchError();
            }

            // 2. W7 check
            if (!engagementConfig.enabled || killSwitchActive) {
                throw new EngagementDisabledError(
                    killSwitchActive ? 'kill switch' : 'config',
                );
            }

            // 3. W2 check
            const dailyCount = deps.db.getDailyOutboundCount();
            if (dailyCount >= engagementConfig.max_daily) {
                throw new RateLimitError(dailyCount, engagementConfig.max_daily);
            }

            // 4. No active session check
            if (!deps.sendWriteCommand) {
                throw new NoActiveSessionError();
            }

            // 5. W5: log 'approved' to write_audit_log
            deps.db.insertWriteAuditLog({
                outbound_id: id,
                action: 'approved',
            });

            // 6. Update status to 'approved'
            deps.db.updateOutboundEntry(id, {
                status: 'approved',
                operator_approved_at: new Date().toISOString(),
            });

            // 7. Send post_comment IPC
            const cmd: IpcPostCommentCommand = {
                cmd: 'post_comment',
                platform: 'twitter',
                post_id: entry.target_post_id,
                reply_to_comment_id: entry.target_comment_id ?? undefined,
                text: currentText,
                outbound_id: id,
                text_hash: textHash,
            };
            deps.sendWriteCommand(cmd);

            // 8. Wait for write_result (timeout 30s)
            return new Promise<ApproveResult>((resolve) => {
                const timeout = setTimeout(() => {
                    writeResultHandlers.delete(id);
                    deps.db.updateOutboundEntry(id, {
                        status: 'failed',
                        error_message: 'timeout: no write_result received',
                    });
                    deps.db.insertWriteAuditLog({
                        outbound_id: id,
                        action: 'failed',
                        details: JSON.stringify({ error: 'timeout' }),
                    });
                    resolve({ success: false, error: 'timeout' });
                }, 30_000);

                writeResultHandlers.set(id, (result) => {
                    clearTimeout(timeout);
                    if (result.status === 'success') {
                        deps.db.updateOutboundEntry(id, {
                            status: 'sent',
                            sent_at: result.posted_at ?? new Date().toISOString(),
                        });
                        deps.db.insertWriteAuditLog({
                            outbound_id: id,
                            action: 'sent',
                        });
                        resolve({ success: true, comment_id: result.comment_id });
                    } else {
                        deps.db.updateOutboundEntry(id, {
                            status: 'failed',
                            error_message: result.error ?? 'unknown',
                        });
                        deps.db.insertWriteAuditLog({
                            outbound_id: id,
                            action: 'failed',
                            details: JSON.stringify({ error: result.error }),
                        });
                        resolve({ success: false, error: result.error });
                    }
                });
            });
        },

        async edit(id: number, newText: string): Promise<EditResult> {
            const entry = deps.db.getOutboundEntry(id);
            if (!entry) throw new Error('Entry not found');

            const filterResult = await runOutboundFilter(
                newText,
                deps.outboundFilter.operatorIdentity,
                deps.outboundFilter.ethicalBoundaries,
                deps.outboundFilter.ollama,
            );

            const boundaryBlocked =
                !filterResult.passed &&
                filterResult.boundary.result === 'block';

            deps.db.updateOutboundEntry(id, {
                final_text: filterResult.scrubbed_text,
                filter_report: JSON.stringify(filterResult),
            });

            deps.db.insertWriteAuditLog({
                outbound_id: id,
                action: 'edited',
                details: JSON.stringify({
                    boundary_blocked: boundaryBlocked,
                    original_text: newText,
                }),
            });

            return {
                success: true,
                filter_report: filterResult,
                boundary_blocked: boundaryBlocked,
                updated_text: filterResult.scrubbed_text,
            };
        },

        async discard(id: number): Promise<void> {
            deps.db.updateOutboundEntry(id, { status: 'discarded' });
            deps.db.insertWriteAuditLog({
                outbound_id: id,
                action: 'discarded',
            });
        },

        async killSwitch(): Promise<KillSwitchResult> {
            killSwitchActive = true;

            const pending = deps.db.getPendingOutbound();
            for (const entry of pending) {
                deps.db.updateOutboundEntry(entry.id, { status: 'discarded' });
                deps.db.insertWriteAuditLog({
                    outbound_id: entry.id,
                    action: 'kill_switch',
                });
            }

            return { discarded_count: pending.length };
        },
    };
}
