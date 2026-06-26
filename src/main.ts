// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3 Module 6 — Application Entry Point
 *
 * Wires all modules together and starts the application.
 * Exports `startApp()` for testability.
 *
 * Startup sequence:
 * 1. Parse CLI arguments
 * 2. Load config (ConfigManager)
 * 3. Apply CLI overrides
 * 4. Auto-generate API token if empty
 * 5. Init DatabaseManager
 * 6. Init AuditLogger
 * 7. Init OllamaClient + health check
 * 8. Create ScraperAdapter
 * 9. Build pipeline wrapper (runPipeline)
 * 10. Init Scheduler
 * 11. Handle --trigger-once (early exit)
 * 12. Create Express app + register routes
 * 13. Start HTTP server
 * 14. Start scheduler (unless --no-scheduler)
 * 15. Register signal handlers
 * 16. Log startup complete
 *
 * @module main
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Server } from "node:http";
import { parseCliArgs, printHelp, type CliOptions } from "./cli.js";
import { ConfigManager } from "./config/manager.js";
import { ensureConfigScaffold } from "./config/scaffold.js";
import { DatabaseManager } from "./storage/database.js";
import { AuditLogger } from "./storage/audit_logger.js";
import { OllamaClient } from "./llm/ollama_client.js";
import { createAdapter, createDockerAdapter } from "./scraper/index.js";
import type { DockerScraperAdapter } from "./scraper/index.js";
import { IpcManager } from "./core/ipc_manager.js";
import { createCommentsDataHandler } from "./engagement/comment_scraper.js";
import { createQueueManager, NoActiveSessionError } from "./engagement/queue_manager.js";
import type { IpcWriteResultMessage } from "./schemas/ipc_messages.js";
import type { IpcPostCommentCommand } from "./engagement/ipc_commands.js";
import { runIntegrityChecks } from "./core/integrity.js";
import { listContainersByImage, removeContainer } from "./core/docker_cli.js";
import { checkPanicFile, acknowledgePanicFile, runGuardianCrossVerification } from "./core/guardian_verify.js";
import { setCachedIntegrityReport } from "./server/routes/integrity.js";
import { ValuesEngine } from "./values/engine.js";
import { ArchetypeLoader } from "./onboarding/archetype-loader.js";
import { VALUES_CATEGORIES } from "./types/values.js";
import {
    runCycle,
    buildPipelineConfig,
    type PipelineDependencies,
} from "./pipeline/index.js";
import type { NormalizedPost } from "./schemas/normalized_post.js";
import { Scheduler } from "./scheduler/index.js";
import type { PipelineCycleResult } from "./scheduler/types.js";
import { createApp } from "./server/app.js";
import type { AppDependencies } from "./server/types.js";
import { registerAllRoutes } from "./server/routes/index.js";

type MobileRuntimeDeps = NonNullable<AppDependencies["mobile"]>;
import { createSetupStatusRouter } from "./server/routes/setup_status.js";
import { mediaRouter } from "./server/routes/media.js";
import { MediaDownloadQueue } from "./media/queue.js";
import { setCachedValuesStatus } from "./server/routes/values.js";
import { createMasterKeyProvider, masterKeyEnvProblem, keyFingerprint, type MasterKeyProvider } from "./credentials/master_key_provider.js";
import { CredentialManager } from "./credentials/manager.js";
import { CredentialStoreCorruptError, DecryptionError } from "./credentials/types.js";
import { handleAuthCommand } from "./credentials/cli_auth.js";

// ═══════════════════════════════════════════════════════════════
// AppContext — returned by startApp for testing/control
// ═══════════════════════════════════════════════════════════════

export interface AppContext {
    server: Server | null;
    scheduler: Scheduler;
    database: DatabaseManager;
    shutdown: () => Promise<void>;
}

// ═══════════════════════════════════════════════════════════════
// Token generation
// ═══════════════════════════════════════════════════════════════

/** Generate a cryptographically secure 64-character hex token. */
export function generateToken(): string {
    return randomBytes(32).toString("hex");
}

// ═══════════════════════════════════════════════════════════════
// Audit buffer — collects entries before DB init (Step 0)
// ═══════════════════════════════════════════════════════════════

interface BufferedAuditEntry {
    actor: string;
    action: string;
    target?: string;
    metadata?: Record<string, unknown>;
}

const auditBuffer: BufferedAuditEntry[] = [];

// ═══════════════════════════════════════════════════════════════
// Interactive stdin prompt
// ═══════════════════════════════════════════════════════════════

/**
 * Prompt user for input on stdin. Returns the trimmed line.
 * Used for --skip-integrity and panic acknowledgment.
 */
function promptStdin(question: string): Promise<string> {
    return new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer.trim());
        });
    });
}

// ═══════════════════════════════════════════════════════════════
// startApp — main entry point (testable)
// ═══════════════════════════════════════════════════════════════

export async function startApp(
    options?: Partial<CliOptions>,
): Promise<AppContext> {
    // ── Step 1: Parse CLI ─────────────────────────────────
    const cliOptions: CliOptions = { ...parseCliArgs([]), ...options };

    if (cliOptions.help) {
        printHelp();
        process.exit(0);
    }

    // ── Auth subcommand dispatch (Shell 12) ────────────────
    if (cliOptions.authSubcommand) {
        const result = await handleAuthCommand(
            cliOptions.authSubcommand,
            cliOptions.configDir,
        );
        for (const line of result.output) {
            console.log(line);
        }
        process.exit(result.exitCode);
    }

    console.log("[main] Starting OpenAlter...");
    console.log(`[main] Config directory: ${cliOptions.configDir}`);

    // ── Step 0a: Panic file check ─────────────────────────
    const projectRoot = path.resolve(import.meta.dirname, "..");
    const panicContent = checkPanicFile(projectRoot);
    if (panicContent) {
        console.error("[main] 🚨 GUARDIAN PANIC from previous run!");
        console.error(`[main]   Reason: ${panicContent.reason}`);
        console.error(`[main]   Failures: ${panicContent.failures.length}`);
        console.error(`[main]   Timestamp: ${panicContent.timestamp}`);

        // In non-interactive mode (--trigger-once), acknowledge automatically
        if (!cliOptions.triggerOnce) {
            const confirmed = await promptStdin(
                '[main] Type ACKNOWLEDGE to proceed (panic file will be preserved): ',
            );
            if (confirmed !== 'ACKNOWLEDGE') {
                console.error('[main] ❌ Panic not acknowledged. Exiting.');
                process.exit(1);
            }
        }

        const ackPath = acknowledgePanicFile(projectRoot);
        console.log(`[main] Panic file acknowledged → ${ackPath}`);
        // Buffer audit entry for later
        auditBuffer.push({
            actor: 'operator',
            action: 'guardian_panic_acknowledged',
            target: ackPath ?? undefined,
            metadata: { failures: panicContent.failures.length },
        });
    }

    // ── Step 0b/0c: Integrity check ──────────────────────
    const manifestPath = path.join(projectRoot, "integrity.json");
    if (fs.existsSync(manifestPath)) {
        const report = await runIntegrityChecks(manifestPath, {
            projectRoot,
            configDir: cliOptions.configDir,
        });

        setCachedIntegrityReport(report);

        if (report.status === 'fail') {
            console.error(`[main] 🔴 INTEGRITY CHECK FAILED — ${report.summary.critical} critical issue(s)`);
            for (const r of report.results.filter(r => r.severity === 'critical')) {
                console.error(`[main]   ${r.path ?? r.check}: ${r.reason}`);
            }

            if (cliOptions.skipIntegrity) {
                const confirmed = await promptStdin(
                    '[main] --skip-integrity: Type SKIP to continue despite failures: ',
                );
                if (confirmed !== 'SKIP') {
                    console.error('[main] ❌ Integrity skip not confirmed. Exiting.');
                    process.exit(1);
                }
                console.warn('[main] ⚠️  Integrity check SKIPPED by operator');
                auditBuffer.push({
                    actor: 'operator',
                    action: 'integrity_check_skipped',
                    metadata: {
                        critical: report.summary.critical,
                        warnings: report.summary.warnings,
                    },
                });
            } else {
                console.error('[main] Use --skip-integrity to bypass (requires typing SKIP).');
                process.exit(1);
            }
        } else if (report.status === 'warn') {
            console.warn(`[main] ⚠️  Integrity check: ${report.summary.warnings} warning(s)`);
            for (const r of report.results.filter(r => r.severity === 'warning')) {
                console.warn(`[main]   ${r.path ?? r.check}: ${r.reason}`);
            }
        } else {
            console.log(`[main] ✅ Integrity check passed (${report.duration_ms}ms)`);
        }

        auditBuffer.push({
            actor: 'system',
            action: 'integrity_check_completed',
            metadata: {
                status: report.status,
                critical: report.summary.critical,
                warnings: report.summary.warnings,
                duration_ms: report.duration_ms,
            },
        });
    } else {
        console.log("[main] ℹ No integrity.json — development mode (integrity check skipped)");
    }

    // ── Step 2: Ensure config files exist (seed defaults on first run) ─
    const created = await ensureConfigScaffold(cliOptions.configDir);
    if (created.length > 0) {
        console.log(
            `[main] First-run setup — seeded defaults: ${created.join(", ")}`,
        );
        console.log(
            "[main] Open the dashboard to complete onboarding (http://localhost:3847)",
        );
    }

    const configManager = new ConfigManager(cliOptions.configDir);
    await configManager.loadAll();
    let operatorConfig = configManager.getOperatorConfig();

    // ── Step 3: Apply CLI overrides ───────────────────────
    if (cliOptions.port !== undefined || cliOptions.host !== undefined) {
        const serverPatch: Record<string, unknown> = {};
        if (cliOptions.port !== undefined) serverPatch.port = cliOptions.port;
        if (cliOptions.host !== undefined) serverPatch.host = cliOptions.host;

        // Apply overrides in-memory (don't persist CLI overrides to disk)
        operatorConfig = {
            ...operatorConfig,
            server: { ...operatorConfig.server, ...serverPatch },
        };
        console.log(`[main] CLI overrides applied: ${JSON.stringify(serverPatch)}`);
    }

    // ── Step 4: Auto-generate API token if empty ──────────
    if (!operatorConfig.server.api_token) {
        const token = generateToken();
        console.log(`[main] Auto-generated API token: ${token}`);
        console.log("[main] ⚠ Save this token — it won't be shown again!");

        // Persist token to config file (best-effort — if fails, in-memory override still works)
        try {
            await configManager.update("operator", (current) => {
                const op = current as Record<string, unknown>;
                const srv = (op.server ?? {}) as Record<string, unknown>;
                return { ...op, server: { ...srv, api_token: token } } as typeof current;
            });
        } catch {
            console.warn("[main] ⚠ Could not persist token to config file");
        }

        operatorConfig = { ...operatorConfig, server: { ...operatorConfig.server, api_token: token } };
    }

    // ── Step 5: Init DatabaseManager ──────────────────────
    const database = new DatabaseManager(operatorConfig.storage.db_path);
    database.initialize();
    console.log(`[main] Database initialized: ${operatorConfig.storage.db_path}`);

    // ── Step 6: Init AuditLogger ──────────────────────────
    const audit = new AuditLogger(database);
    const startupTime = Date.now();

    // ── Flush buffered audit entries from Step 0 ─────────
    for (const entry of auditBuffer) {
        audit.log(
            entry.actor as "system" | "operator",
            entry.action,
            entry.target,
            entry.metadata,
        );
    }
    auditBuffer.length = 0;

    // ── Step 6c: Credential store initialization ──
    let masterKeyProvider: MasterKeyProvider | null = null;
    let credentialManager: CredentialManager | null = null;
    let credentialStoreWarning: string | null = null;

    // Hard-fail on a present-but-unusable MASTER_KEY: never boot half-configured
    // behind an insecure default. An *unset* MASTER_KEY is fine — that's the
    // local keychain/prompt path. Checked before unlock() consumes the var.
    const masterKeyProblem = masterKeyEnvProblem(process.env.MASTER_KEY);
    if (masterKeyProblem) {
        console.error(`[main] ❌ ${masterKeyProblem} Refusing to start.`);
        console.error("[main]    Run `pnpm run setup:keys` before starting (it writes MASTER_KEY to .env),");
        console.error("[main]    or unset MASTER_KEY to use the OS keychain (local/testing).");
        process.exit(1);
    }
    // Capture source + fingerprint now — unlock() deletes process.env.MASTER_KEY.
    const masterKeyFromEnv = process.env.MASTER_KEY;
    const masterKeySource = masterKeyFromEnv ? "env(.env)" : "keychain/prompt";
    const masterKeyFp = masterKeyFromEnv ? keyFingerprint(masterKeyFromEnv) : null;

    try {
        masterKeyProvider = createMasterKeyProvider();
        await masterKeyProvider.unlock();

        audit.log("system", "masterkey.unlocked", undefined, {
            platform: process.platform,
            method: masterKeyFromEnv ? "env" : (process.platform === "darwin" ? "keychain" : "prompt"),
        });
        console.log(
            `[main] ✅ Master key unlocked (source=${masterKeySource}`
            + `${masterKeyFp ? `, fingerprint=${masterKeyFp}` : ""})`,
        );

        credentialManager = new CredentialManager({
            storePath: path.join(cliOptions.configDir, "credentials.enc"),
            masterKeyProvider,
            audit: (entry) => audit.log(entry.actor as "system" | "operator", entry.action, entry.target, entry.metadata),
        });

        try {
            await credentialManager.initialize();
            console.log("[main] ✅ Credential store initialized");

            // Check for expired twitter session — non-fatal
            const twitterStatus = credentialManager.getStatus("twitter_session");
            if (twitterStatus === "expired") {
                credentialStoreWarning = "Twitter session expired — re-authentication required";
                console.warn(`[main] ⚠️  ${credentialStoreWarning}`);
            }
        } catch (initErr) {
            if (initErr instanceof CredentialStoreCorruptError) {
                credentialStoreWarning = "Credential store is corrupt. Run `shell auth repair` to attempt recovery.";
                console.error(`[main] ❌ ${credentialStoreWarning}`);
                // Non-fatal: continue without credentials
                credentialManager = null;
            } else if (initErr instanceof DecryptionError) {
                console.error("[main] ❌ Wrong master key — cannot decrypt credential store.");
                process.exit(1);
            } else {
                throw initErr;
            }
        }
    } catch (keyErr) {
        if ((keyErr as Error).message?.includes("master key") || (keyErr as Error).message?.includes("keychain")) {
            console.error(`[main] ❌ Failed to unlock master key: ${(keyErr as Error).message}`);
            console.error("[main] Continuing without credential store.");
            // Non-fatal for development — allow startup without keychain
            masterKeyProvider = null;
            credentialManager = null;
        } else if (keyErr instanceof DecryptionError) {
            console.error("[main] ❌ Wrong master key — cannot decrypt credential store.");
            process.exit(1);
        } else {
            // Re-throw unexpected errors
            throw keyErr;
        }
    }

    // ── Step 6b: Guardian cross-verification ──────────────
    if (fs.existsSync(manifestPath)) {
        const guardianResult = runGuardianCrossVerification(manifestPath, projectRoot);
        audit.log("guardian", "integrity_cross_verify", undefined, {
            match: guardianResult.match,
            failures: guardianResult.failures.length,
            guardian_hash: guardianResult.guardianComputedHash.substring(0, 16),
            core_hash: guardianResult.coreManifestHash.substring(0, 16),
        });
        if (guardianResult.match) {
            console.log("[main] ✅ Guardian cross-verification passed");
        } else {
            console.error(`[main] 🚨 Guardian cross-verification FAILED — ${guardianResult.failures.length} issue(s)`);
            console.error("[main]   Dead Man Switch activated — see .guardian-panic file");
        }
    }

    // Shell 4 Module 3 — Point #15: Enhanced app_startup metadata
    audit.log("system", "app_startup", undefined, {
        configDir: cliOptions.configDir,
        triggerOnce: cliOptions.triggerOnce,
        noScheduler: cliOptions.noScheduler,
        network_mode: operatorConfig.security.network_mode,
        models: {
            l2: operatorConfig.models.l2,
            l3: operatorConfig.models.l3,
            embedding: operatorConfig.models.embedding,
        },
    });

    // ── Step 7a: Init ValuesEngine (Shell 8) ──────────────
    const valuesEngine = new ValuesEngine();
    valuesEngine.loadValues(
        operatorConfig.identity.values,
        operatorConfig.identity.self_description,
    );

    // Shell 17 M1.5 — keep ValuesEngine in sync with config edits. Without
    // this, PATCH /api/v1/config on identity.values.* or .self_description
    // updates operator.yaml but the compiled L2/L3 fragments stay stale
    // until process restart.
    configManager.onReload((newOp) => {
        valuesEngine.reload(
            newOp.identity.values,
            newOp.identity.self_description,
        );
    });

    const appliedCategories = valuesEngine.getAppliedCategories();
    if (appliedCategories.length > 0) {
        audit.log("system", "values_loaded", undefined, {
            categories: appliedCategories,
            counts: {
                epistemic: operatorConfig.identity.values.epistemic.length,
                deliberative: operatorConfig.identity.values.deliberative.length,
                ethical_boundaries: operatorConfig.identity.values.ethical_boundaries.length,
                communication: operatorConfig.identity.values.communication.length,
            },
        });
        console.log(`[main] Values Engine: ${appliedCategories.length} categories active (${appliedCategories.join(", ")})`);
    } else {
        console.log("[main] Values Engine: no values configured");
    }

    // Set cached values status for API endpoint.
    // Counts reflect VALIDATED values (post prompt-injection filter), not raw YAML counts.
    // Warnings surface silent rejections so operators learn why their edits didn't take effect.
    const validated = valuesEngine.getValidated();
    const warnings: string[] = [];
    for (const cat of VALUES_CATEGORIES) {
        const rawLen = operatorConfig.identity.values[cat].length;
        const validLen = validated[cat].length;
        if (rawLen > 0 && validLen < rawLen) {
            warnings.push(
                `${cat}: ${rawLen - validLen} of ${rawLen} values rejected — matched a forbidden prompt-injection pattern. See docs/values.md#validation.`,
            );
        }
    }
    if (warnings.length > 0) {
        for (const w of warnings) console.warn(`[main] Values Engine: ${w}`);
    }
    setCachedValuesStatus({
        active: appliedCategories.length > 0,
        categories: appliedCategories,
        counts: {
            epistemic: validated.epistemic.length,
            deliberative: validated.deliberative.length,
            ethical_boundaries: validated.ethical_boundaries.length,
            communication: validated.communication.length,
        },
        values: { ...validated },
        warnings,
        lastError: null,
    });

    // ── Step 7a.5: Init onboarding ArchetypeLoader (Shell 17) ─
    // Loads all bundled archetypes from src/onboarding/archetypes/*.yaml.
    // Fails fast if any file is corrupted or two archetypes share an id — a
    // bad PR can't boot the server into a state where /onboarding/archetypes
    // returns malformed entries.
    const archetypeLoader = new ArchetypeLoader();
    await archetypeLoader.loadAll();
    console.log(`[main] Archetype Loader: ${archetypeLoader.list().length} archetypes loaded`);

    // ── Step 7b: Init OllamaClient + health check ─────────
    const ollama = new OllamaClient({
        baseUrl: operatorConfig.ollama.base_url,
        timeoutChatMs: operatorConfig.ollama.timeout_chat_ms,
        timeoutEmbedMs: operatorConfig.ollama.timeout_embed_ms,
        networkMode: operatorConfig.security.network_mode,
    });

    let ollamaHealthy = false;
    try {
        const health = await ollama.healthCheck();
        ollamaHealthy = health.ok;
        if (health.ok) {
            console.log(`[main] Ollama connected: v${health.version ?? "unknown"}, ${health.models.length} model(s)`);
            // Shell 4 Module 3 — Point #16: Ollama connected
            audit.log("system", "ollama_connected", operatorConfig.ollama.base_url, {
                version: health.version,
                models: health.models,
            });
        } else {
            console.warn("[main] ⚠ Ollama health check returned ok=false");
            // Shell 4 Module 3 — Point #16: Ollama disconnected
            audit.log("system", "ollama_disconnected", operatorConfig.ollama.base_url, {
                reason: "health_check_failed",
            });
        }
    } catch (err) {
        console.warn(`[main] ⚠ Ollama not reachable: ${(err as Error).message}`);
        console.warn("[main]   Pipeline cycles will fail until Ollama is available");
        // Shell 4 Module 3 — Point #16: Ollama disconnected
        audit.log("system", "ollama_disconnected", operatorConfig.ollama.base_url, {
            reason: "connection_failed",
            error: (err as Error).message,
        });
    }

    // ── Step 8: Create ScraperAdapter ─────────────────────
    let dockerAdapter: DockerScraperAdapter | null = null;

    const adapter = (() => {
        if (operatorConfig.scheduler.adapter === "docker") {
            if (!credentialManager) {
                console.error("[main] ❌ Docker adapter requires credential store. Fix credentials first.");
                process.exit(1);
            }

            const ipcManager = new IpcManager();

            // Build engagement callbacks (Shell 13 wiring for Docker session)
            const engagementEnabled = operatorConfig.engagement?.enabled ?? false;
            const engagementCallbacks = engagementEnabled ? {
                onCommentsData: createCommentsDataHandler(database),
                onWriteResult: (result: IpcWriteResultMessage) => {
                    // Shell 15 M0: Dispatch write_result to QueueManager's registered handler
                    writeResultDispatcher?.(result);
                },
            } : undefined;

            const da = createDockerAdapter(
                {
                    image: operatorConfig.docker.scraper_image,
                    network: operatorConfig.docker.scraper_network,
                    containerNamePrefix: operatorConfig.docker.container_name_prefix,
                    sessionTimeoutMs: operatorConfig.docker.session_timeout_ms,
                    heartbeatTimeoutMs: 60_000,
                },
                {
                    credentialManager,
                    ipcManager,
                    auditLogger: (entry) => audit.log(
                        entry.actor as "system" | "operator" | "scraper" | "guardian",
                        entry.action,
                        entry.target,
                        entry.metadata,
                    ),
                    engagementCallbacks,
                },
            );

            dockerAdapter = da;
            return da;
        }

        return createAdapter({
            scheduler: operatorConfig.scheduler,
            scraper: operatorConfig.scraper,
        });
    })();
    console.log(`[main] Scraper adapter: ${adapter.name}`);

    // ── Step 8b: Docker health check ──────────────────────
    if (dockerAdapter) {
        const dockerHealth = await dockerAdapter.healthCheck();
        if (dockerHealth.ok) {
            console.log(`[main] ✅ ${dockerHealth.message}`);
        } else {
            console.warn(`[main] ⚠️  ${dockerHealth.message}`);
        }
    }

    // ── Step 8c: Init QueueManager (Shell 15 M0) ──────────
    // writeResultDispatcher is captured by QueueManager's onWriteResult registration.
    // Docker engagement callbacks (line ~468) reference this via closure.
    let writeResultDispatcher: ((result: IpcWriteResultMessage) => void) | undefined;

    const queueManager = createQueueManager(
        operatorConfig.engagement,
        {
            db: database,
            auditLogger: audit,
            outboundFilter: {
                operatorIdentity: {},  // identity.name not in schema yet — both fields optional
                ethicalBoundaries: operatorConfig.identity?.values?.ethical_boundaries ?? [],
                ollama: ollamaHealthy ? ollama : null,
            },
            sendWriteCommand: dockerAdapter
                ? (cmd: IpcPostCommentCommand) => {
                    const sendFn = dockerAdapter!.getSendCommand();
                    if (!sendFn) throw new NoActiveSessionError();
                    sendFn(JSON.stringify(cmd) + '\n');
                }
                : undefined,
            onWriteResult: (handler) => {
                // QueueManager calls this once at construction to register its dispatcher
                writeResultDispatcher = handler;
            },
        },
    );
    console.log('[main] ✅ QueueManager initialized');

    // ── Step 8d: Init media download queue ────────────────
    // Construction kicks off async init (startup .tmp sweep + BytesBudget seed
    // from on-disk file sizes). The queue is safe to enqueue into before
    // whenReady() resolves — the first run() awaits it internally.
    const mediaDownloadQueue = new MediaDownloadQueue({
        audit,
        db: database,
        cfg: operatorConfig.scraper.media_download,
    });
    console.log(
        `[main] MediaDownloadQueue: mode=${operatorConfig.scraper.media_download.mode} types=[${operatorConfig.scraper.media_download.types.join(",")}]`,
    );

    // ── Step 9: Build pipeline wrapper ────────────────────
    const pipelineDeps: PipelineDependencies = {
        ollama,
        db: database,
        auditLogger: audit,
        mediaQueue: mediaDownloadQueue,
        // Shell 14 M3: Wire sendCommand from DockerScraperAdapter
        sendCommand: dockerAdapter
            ? (data: string) => {
                const fn = dockerAdapter!.getSendCommand();
                if (fn) fn(data);
                // undefined = no active session → silently skip (non-fatal)
            }
            : undefined,
    };

    const runPipeline = async (
        posts: NormalizedPost[],
        options?: { signal?: AbortSignal },
    ): Promise<PipelineCycleResult> => {
        const cycleId = `cycle-${Date.now()}-${randomBytes(4).toString("hex")}`;
        // Re-read per cycle so dashboard edits to filters.yaml / operator.yaml
        // take effect on the next run without a restart. Only the fields the
        // pipeline actually re-reads get hot-reload semantics — long-lived
        // subsystems (scheduler, ollama client, engagement) keep their
        // boot-time snapshot. See dashboard_allowlist.ts restartRequired.
        const pipelineConfig = buildPipelineConfig(
            configManager.getOperatorConfig(),
            configManager.getFiltersConfig(),
            cycleId,
            true, // useStructuredOutputs — default for PoC
            valuesEngine,
        );
        const result = await runCycle(posts, pipelineConfig, pipelineDeps, options);
        return {
            success: result.success,
            failedStage: result.failedStage ?? undefined,
            error: result.error ?? undefined,
            stats: {
                totalPosts: result.stats.totalPosts,
                postsShown: result.stats.finalShown,
                postsFiltered:
                    result.stats.filteredL1 + result.stats.filteredL2 + result.stats.belowThreshold,
                processingTimeMs: result.stats.processingTimeMs,
            },
        };
    };

    // ── Step 10: Init Scheduler ───────────────────────────
    const scheduler = new Scheduler({
        adapter,
        runPipeline,
        db: database,
        audit,
        config: operatorConfig.scheduler,
        credentials: credentialManager,
    });
    console.log("[main] Scheduler initialized");

    // ── Step 11: Handle --trigger-once ────────────────────
    if (cliOptions.triggerOnce) {
        console.log("[main] --trigger-once: running single cycle...");
        try {
            const result = await scheduler.trigger();
            console.log(`[main] Cycle complete: ${result.outcome}`);
            if (result.pipelineResult) {
                const stats = result.pipelineResult.stats;
                console.log(
                    `[main]   ${stats.totalPosts} scraped → ${stats.postsShown} shown, ${stats.postsFiltered} filtered`,
                );
            }
        } catch (err) {
            console.error(`[main] Cycle failed: ${(err as Error).message}`);
        }
        database.close();
        return { server: null, scheduler, database, shutdown: async () => { } };
    }

    // ── Step 12: Create Express app ───────────────────────
    const ollamaHealthCheck = async () => {
        const health = await ollama.healthCheck();
        return {
            ok: health.ok,
            version: health.version ?? undefined,
            models: health.models,
        };
    };

    // Detect dashboard build
    const dashboardDistPath = path.resolve(import.meta.dirname, "../dashboard/dist");
    const dashboardExists = fs.existsSync(path.join(dashboardDistPath, "index.html"));

    // Shell 15: Mobile bridge wiring (opt-in via config.mobile.enabled).
    let mobileDeps: MobileRuntimeDeps | undefined;
    if (operatorConfig.mobile.enabled) {
        const { DeviceRepo } = await import("./server/auth/device_repo.js");
        const { TokenCache } = await import("./server/auth/token_cache.js");
        const { PairingWindow } = await import("./server/pairing_window.js");
        const deviceRepo = new DeviceRepo(database);
        const tokenCache = new TokenCache(deviceRepo, {
            ttlMs: operatorConfig.mobile.token_cache_ttl_sec * 1000,
        });
        const pairingWindow = new PairingWindow();
        mobileDeps = {
            config: operatorConfig.mobile,
            deviceRepo,
            tokenCache,
            pairingWindow,
        };
        console.log(
            `[main] Mobile bridge: ✓ enabled on ${operatorConfig.mobile.tailscale_interface_ip}:${operatorConfig.mobile.port}`,
        );
    }

    const app = createApp({
        config: operatorConfig.server,
        audit,
        db: database,
        scheduler,
        dashboardPath: dashboardExists ? dashboardDistPath : undefined,
        // Shell 15 M1: Setup status registered BEFORE auth
        setupStatusRouter: createSetupStatusRouter({
            db: database,
            credentialManager: credentialManager ?? undefined,
            configManager,
        }),
        // Scraper media: signed-URL auth, registered BEFORE bearer auth.
        mediaRouter: mediaRouter({
            db: database,
            apiToken: operatorConfig.server.api_token,
            storageDir: operatorConfig.scraper.media_download.storage_dir,
        }),
        mobile: mobileDeps,
        registerRoutes: (expressApp) => {
            registerAllRoutes(expressApp, {
                db: database,
                audit,
                scheduler,
                adapter,
                ollamaHealthCheck,
                credentialManager: credentialManager ?? undefined,
                queueManager,  // Shell 15 M0: enables outbound queue endpoints
                mobile: mobileDeps
                    ? {
                          deviceRepo: mobileDeps.deviceRepo,
                          pairingWindow: mobileDeps.pairingWindow,
                          config: mobileDeps.config,
                      }
                    : undefined,
                configManager,  // Shell 16: dashboard config editor
                ollama,         // Shell 16: filter dry-run
                valuesEngine,   // Shell 16: inject prompt fragments into dry-run
                apiToken: operatorConfig.server.api_token,  // Feed uses this to sign media URLs
            }, {
                archetypeLoader,
                configDir: cliOptions.configDir,
            });
        },
    });

    if (dashboardExists) {
        console.log("[main] Dashboard: ✓ Serving from dashboard/dist");
    } else {
        console.warn('[main] Dashboard: ✗ No build found. Run "pnpm run build:dashboard".');
    }

    // ── Step 13: Start HTTP server ────────────────────────
    // Docker containers must bind to 0.0.0.0 for port forwarding.
    // HOST env var overrides config (e.g. HOST=0.0.0.0 in docker-compose).
    const serverHost = process.env.HOST || operatorConfig.server.host;
    const server = app.listen(
        operatorConfig.server.port,
        serverHost,
        () => {
            console.log(
                `[main] HTTP server listening on ${serverHost}:${operatorConfig.server.port}`,
            );
        },
    );

    // Shell 15: second listener on the Tailscale CGNAT interface so mobile
    // clients on the tailnet can reach the server without exposing the admin
    // loopback. Same Express instance — both listeners go through the same
    // middleware stack (auth, ip_guard, rate limit).
    let mobileServer: Server | null = null;
    if (mobileDeps) {
        mobileServer = app.listen(
            mobileDeps.config.port,
            mobileDeps.config.tailscale_interface_ip,
            () => {
                console.log(
                    `[main] Mobile listener on ${mobileDeps!.config.tailscale_interface_ip}:${mobileDeps!.config.port}`,
                );
            },
        );
    }

    // Reap orphan openalter-spawned containers from a previous run.
    // Image filter `openalter-scraper:latest` is the ownership signature —
    // both the scheduler (docker_adapter.ts) and the reauth flow
    // (reauth_flow.ts) spawn containers from this locally-built image.
    // Runs unconditionally: gating on `scheduler.adapter === "docker"`
    // would silently leak reauth orphans for users running with adapter "file".
    {
        const orphans = await listContainersByImage("openalter-scraper:latest");
        if (orphans.length > 0) {
            console.log(`[main] Reaping ${orphans.length} orphan scraper container(s)`);
            // allSettled so one failed remove doesn't skip the rest of the batch.
            await Promise.allSettled(orphans.map(removeContainer));
        }
    }

    // ── Step 14: Start scheduler ──────────────────────────
    if (!cliOptions.noScheduler && operatorConfig.scheduler.enabled) {
        await scheduler.start();
        console.log(
            `[main] Scheduler started (interval: ${operatorConfig.scheduler.interval_minutes}m)`,
        );
    } else {
        console.log("[main] Scheduler disabled (--no-scheduler or config)");
    }

    // ── Step 15: Graceful shutdown ────────────────────────
    let shutdownInProgress = false;

    const shutdown = async (): Promise<void> => {
        if (shutdownInProgress) {
            console.log("[main] Force exit.");
            process.exit(1);
        }
        shutdownInProgress = true;
        console.log("[main] Shutting down...");

        // 1. Close HTTP server (stop accepting new connections)
        await new Promise<void>((resolve) => {
            server.close(() => resolve());
        });
        if (mobileServer) {
            await new Promise<void>((resolve) => {
                mobileServer!.close(() => resolve());
            });
        }
        console.log("[main] HTTP server closed");

        // 2. Stop scheduler (wait for current cycle)
        await scheduler.stop();
        console.log("[main] Scheduler stopped");

        // 2a. Stop and remove any scraper containers spawned via Docker socket.
        // scheduler.stop() signals its sessions but doesn't reap the containers,
        // and reauth-spawned containers aren't visible to the scheduler at all.
        try {
            const ours = await listContainersByImage("openalter-scraper:latest");
            if (ours.length > 0) {
                console.log(`[main] Removing ${ours.length} scraper container(s)`);
                await Promise.allSettled(ours.map(removeContainer));
            }
        } catch (err) {
            console.warn("[main] Scraper container cleanup on shutdown failed:", err);
        }

        // 2b. Drain in-flight media downloads (bounded wait; pending dropped).
        await mediaDownloadQueue.shutdown(30_000);
        console.log("[main] MediaDownloadQueue drained");

        // 3. Audit shutdown
        // Shell 4 Module 3 — Point #15: Enhanced app_shutdown metadata
        audit.log("system", "app_shutdown", undefined, {
            reason: "graceful",
            uptime_ms: Date.now() - startupTime,
        });

        // 4. Lock master key (Shell 12)
        if (masterKeyProvider) {
            masterKeyProvider.lock();
            audit.log("system", "masterkey.locked", undefined, { reason: "shutdown" });
            console.log("[main] Master key locked");
        }

        // 5. Close database
        database.close();
        console.log("[main] Database closed");
    };

    process.on("SIGINT", () => { void shutdown().then(() => process.exit(0)); });
    process.on("SIGTERM", () => { void shutdown().then(() => process.exit(0)); });

    // ── Step 16: Startup complete ─────────────────────────
    audit.log("system", "app_ready", undefined, {
        port: operatorConfig.server.port,
        host: operatorConfig.server.host,
        ollamaHealthy,
        adapterName: adapter.name,
        schedulerEnabled: !cliOptions.noScheduler && operatorConfig.scheduler.enabled,
    });

    console.log("[main] ✅ OpenAlter ready");

    return { server, scheduler, database, shutdown };
}

// ═══════════════════════════════════════════════════════════════
// Top-level execution guard
// ═══════════════════════════════════════════════════════════════

// Only run when executed directly (not imported)
const isMainModule = /[/\\]main\.[mc]?[jt]s$/.test(process.argv[1] ?? "");
if (isMainModule) {
    startApp().catch((err) => {
        console.error("[main] Fatal error:", err);
        process.exit(1);
    });
}
