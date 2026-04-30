// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 12 Module 4 — Credentials API Routes
 *
 * REST endpoints for credential management.
 * SI-23: ALL responses exclude `value` field.
 * SI-20: Keys are NEVER logged or echoed in response.
 *
 * @module server/routes/credentials
 */

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { RouteDependencies } from "./types.js";
import {
    startReauthFlow,
    type ReauthFlowOptions,
    type ReauthResult,
} from "../../credentials/reauth_flow.js";

// ── Reauth status state machine ──
//
// Tracked per-router so the dashboard can poll readiness instead of racing
// the docker container's boot. Transitions:
//   idle → starting (POST /twitter/reauth)
//   starting → ready (container emits {type:"ready"})
//   ready → completed (cookies captured)
//   starting|ready → failed (timeout/error)

export type ReauthStatus =
    | { state: "idle" }
    | { state: "starting"; startedAt: number }
    | { state: "ready"; startedAt: number; readyAt: number; noVncPort: number }
    | {
        state: "completed";
        startedAt: number;
        completedAt: number;
        handle?: string;
    }
    | {
        state: "failed";
        startedAt: number;
        failedAt: number;
        error: string;
    };

export type StartReauthFn = (options: ReauthFlowOptions) => Promise<ReauthResult>;

// ── Validation schemas ──

const LlmKeyBodySchema = z.object({
    provider: z.enum(["anthropic", "openai"]),
    key: z.string().min(1).max(500),
});

// ── Credential type mapping ──

function llmTypeForProvider(
    provider: "anthropic" | "openai",
): "llm_anthropic" | "llm_openai" {
    return provider === "anthropic" ? "llm_anthropic" : "llm_openai";
}

// ── Router factory ──

export function credentialsRouter(
    deps: RouteDependencies,
    startReauthFn: StartReauthFn = startReauthFlow,
): Router {
    const router = Router();

    let reauthStatus: ReauthStatus = { state: "idle" };

    // GET /api/v1/credentials
    // Returns CredentialSummary[] — SI-23: NEVER includes value fields
    router.get("/", (_req: Request, res: Response) => {
        if (!deps.credentialManager) {
            res.json([]);
            return;
        }
        const list = deps.credentialManager.list();
        res.json(list);
    });

    // GET /api/v1/credentials/:id/status
    // Returns { status: 'active' | 'expired' | 'not_configured' }
    router.get("/:id/status", (req: Request, res: Response) => {
        if (!deps.credentialManager) {
            res.json({ status: "not_configured" });
            return;
        }
        const id = req.params.id as string;
        const status = deps.credentialManager.getStatus(id);
        res.json({ status });
    });

    // POST /api/v1/credentials/twitter/reauth
    // Starts headful browser re-auth flow — fire-and-forget.
    // Dashboard polls GET /twitter/reauth/status for the ready signal before
    // navigating the noVNC popup (avoids ERR_INVALID_HTTP_RESPONSE from
    // hitting websockify before it has bound to port 5900).
    // Returns 202: { started: true, message: string }
    router.post(
        "/twitter/reauth",
        (_req: Request, res: Response) => {
            if (!deps.credentialManager) {
                res.status(503).json({
                    error: "Credential manager not initialized",
                });
                return;
            }

            const startedAt = Date.now();
            reauthStatus = { state: "starting", startedAt };

            const rawPort = process.env.OPENALTER_NOVNC_PORT;
            const parsedPort = rawPort ? Number(rawPort) : NaN;
            const noVncPort =
                Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
                    ? parsedPort
                    : 15900;

            void startReauthFn({
                credentialManager: deps.credentialManager,
                audit: deps.audit
                    ? (entry) => deps.audit.log(entry.actor, entry.action, entry.target, entry.metadata)
                    : undefined,
                noVncPort,
                onReady: () => {
                    reauthStatus = {
                        state: "ready",
                        startedAt,
                        readyAt: Date.now(),
                        noVncPort,
                    };
                },
            })
                .then((result) => {
                    if (result.success) {
                        reauthStatus = {
                            state: "completed",
                            startedAt,
                            completedAt: Date.now(),
                            handle: result.handle,
                        };
                        // Wake the scheduler if it was waiting for a platform.
                        deps.scheduler?.notifyConnectionChanged();
                    } else {
                        reauthStatus = {
                            state: "failed",
                            startedAt,
                            failedAt: Date.now(),
                            error: result.error ?? "unknown",
                        };
                    }
                })
                .catch((err: Error) => {
                    reauthStatus = {
                        state: "failed",
                        startedAt,
                        failedAt: Date.now(),
                        error: err.message,
                    };
                    process.stderr.write(`Reauth flow error: ${err.message}\n`);
                });

            res.status(202).json({
                started: true,
                message:
                    "Re-authentication flow started. Poll /twitter/reauth/status for readiness.",
            });
        },
    );

    // GET /api/v1/credentials/twitter/reauth/status
    // Returns the current reauth state machine snapshot.
    router.get("/twitter/reauth/status", (_req: Request, res: Response) => {
        res.json(reauthStatus);
    });

    // POST /api/v1/credentials/llm
    // Body: { provider, key }
    // Returns 201 on success, 400 on validation failure
    // SI-20: key is NEVER logged or included in response
    router.post(
        "/llm",
        async (req: Request, res: Response) => {
            const result = LlmKeyBodySchema.safeParse(req.body);
            if (!result.success) {
                res.status(400).json({
                    error: "VALIDATION_ERROR",
                    details: result.error.issues,
                });
                return;
            }

            if (!deps.credentialManager) {
                res.status(503).json({
                    error: "Credential manager not initialized",
                });
                return;
            }

            const { provider, key } = result.data;
            const credType = llmTypeForProvider(provider);
            const credId = `llm_${provider}`;

            await deps.credentialManager.set(credId, credType, key, {
                provider,
            });

            // Audit — NEVER include key (SI-20)
            deps.audit?.log("operator", "credential_stored", credId, {
                provider,
                type: credType,
            });

            // Response — NEVER echo key (SI-23)
            res.status(201).json({ message: "Credential stored" });
        },
    );

    // DELETE /api/v1/credentials/:id
    // Returns 204 on success, 404 if not found
    router.delete(
        "/:id",
        async (req: Request, res: Response) => {
            if (!deps.credentialManager) {
                res.status(503).json({
                    error: "Credential manager not initialized",
                });
                return;
            }

            const id = req.params.id as string;
            const existing = deps.credentialManager.get(id);
            if (!existing) {
                res.status(404).json({ error: "NOT_FOUND" });
                return;
            }

            await deps.credentialManager.delete(id);

            // If the deleted credential affects platform connectivity, let the
            // scheduler know — it should drop into waiting_for_setup rather
            // than keep hammering scrape() with no creds.
            deps.scheduler?.notifyConnectionChanged();

            res.status(204).send();
        },
    );

    return router;
}
