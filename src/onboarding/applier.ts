// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Onboarding applier.
 *
 * Writes a ResolvedProfile into:
 *   - operator.yaml: identity.name, identity.self_description,
 *                    identity.values.communication (tone-derived, set-merged),
 *                    identity.values.epistemic (epistemic_seeds, set-merged),
 *                    onboarding.completed_at, onboarding.archetype_ids,
 *                    onboarding.archetype_id (legacy mirror), onboarding.path
 *   - filters.yaml : layer1.muted_keywords, layer2.categories.filter_out,
 *                    layer3.interests (set-merge / upsert)
 *   - DB           : source_priorities rows + onboarding_seeds tracking rows.
 *                    Seed rows are tagged against archetype_ids[0] (the
 *                    primary). The seeds table has UNIQUE(kind, key) so a
 *                    single (kind, key) tuple can only carry one archetype
 *                    tag — multi-category profiles share the primary tag.
 *                    Reset's wipe_seeds iterates the full archetype_ids
 *                    array; secondary IDs return zero rows but the iteration
 *                    is harmless.
 *
 * Atomicity strategy:
 *   Step 1  — update operator.yaml with identity fields (NO completed flag yet)
 *   Step 2  — update filters.yaml with merged seed rules
 *   Step 3  — DB TRANSACTION: upsert source_priorities + insert onboarding_seeds
 *   Step 4  — update operator.yaml to set onboarding.completed_at +
 *             archetype_ids + archetype_id + path
 *   Step 5  — (no-op; ValuesEngine fires via the M1.5 listener on step 1 + 4)
 *
 * Failure rollback:
 *   - step 2 fails → rollback step 1 via configManager.rollback(operator, ts1)
 *   - step 3 fails → rollback steps 1+2
 *   - step 4 fails → leave state at "applied but flag unset"; caller gets a
 *                    partial result with error; idempotent re-apply heals.
 *
 * Concurrency: serialised by apply-lock. The HTTP handler returns 409 for
 * overlapping requests.
 */

import * as path from "node:path";
import { z } from "zod";

import type { ConfigManager } from "../config/manager.js";
import type { OperatorConfig, FiltersConfig } from "../config/schemas.js";
import type { DatabaseManager } from "../storage/database.js";
import type { AuditLogger } from "../storage/audit_logger.js";
import { validateSelfDescription, FORBIDDEN_PATTERNS } from "../values/validator.js";
import { scrubPII } from "../outbound/pii_scrubber.js";
import {
    mergeInterestsRecord,
    mergeStringSet,
    toneToCommunicationValues,
} from "./merge.js";
import type { ResolvedProfile, ApplyResult } from "./schema.js";

// ---------------------------------------------------------------------------
// Error type returned via ApplyError discriminant
// ---------------------------------------------------------------------------

export type ApplyOutcome =
    | { kind: "ok"; result: ApplyResult }
    | { kind: "validation_error"; message: string }
    | { kind: "partial"; message: string; seeded_counts: ApplyResult["seeded_counts"] };

export interface ApplierDeps {
    configManager: ConfigManager;
    db: DatabaseManager;
    audit: AuditLogger;
    configDir: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function mostRecentBackupTimestamp(
    configManager: ConfigManager,
    file: "operator" | "filters",
): Promise<string | null> {
    const history = await configManager.listHistory(file);
    return history.length > 0 ? history[0].timestamp : null;
}

function countInjectionRejections(text: string): number {
    // The validator either accepts the whole string or returns "" — it does
    // not produce a count. Approximate by checking whether any forbidden
    // pattern matches; surface the number of distinct patterns matched so
    // the operator sees when their persona was scrubbed for prompt-injection
    // reasons specifically (vs rejected for length).
    let count = 0;
    for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(text)) count += 1;
    }
    return count;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export async function applyOnboarding(
    profile: ResolvedProfile,
    deps: ApplierDeps,
): Promise<ApplyOutcome> {
    const { configManager, db, audit, configDir } = deps;

    // ── Pre-checks ────────────────────────────────────────────────────────

    const archetypeIds = profile.archetype_ids;
    const primaryArchetypeId = archetypeIds[0];
    const archetypeIdsLabel = archetypeIds.join(",");

    audit.log("operator", "onboarding.started", primaryArchetypeId, {
        archetype_ids: archetypeIds,
        path: profile.path ?? null,
    });

    // Persona scrub: counts injection hits for telemetry; the ValuesEngine
    // applies the same scrubber itself at compile time.
    const scrubbedSelfDescription = validateSelfDescription(profile.self_description);
    const rejectionsCount =
        scrubbedSelfDescription === "" && profile.self_description.trim().length > 0
            ? countInjectionRejections(profile.self_description) || 1
            : 0;

    const piiResult = scrubPII(profile.self_description, { name: profile.identity_name });
    const piiWarnings: string[] = [];
    if (piiResult.piiDetected) {
        for (const action of piiResult.actions) {
            piiWarnings.push(`self_description: ${action.type}`);
        }
    }

    // ── Step 1: operator.yaml identity fields ──────────────────────────────

    const step1 = await configManager.update("operator", (draft) => {
        const op = draft as OperatorConfig;
        if (profile.identity_name) {
            op.identity.name = profile.identity_name;
        }
        op.identity.self_description = scrubbedSelfDescription;

        // Tone → communication values (set-merged, preserves order)
        const toneValues = toneToCommunicationValues(profile.tone);
        const merged = mergeStringSet(op.identity.values.communication, toneValues);
        op.identity.values.communication = merged.result.slice(0, 10);

        // Path B: red_flags arrive as epistemic_seeds, route into
        // identity.values.epistemic via the same Values Engine seed path.
        // ValuesConfigSchema caps epistemic at 10 entries.
        const epistemicSeeds = profile.epistemic_seeds ?? [];
        if (epistemicSeeds.length > 0) {
            const epistemicMerged = mergeStringSet(
                op.identity.values.epistemic,
                epistemicSeeds,
            );
            op.identity.values.epistemic = epistemicMerged.result.slice(0, 10);
        }
        return op;
    });

    if (!step1.success) {
        return { kind: "validation_error", message: `operator.yaml step 1: ${step1.error}` };
    }

    const operatorBackupTs1 = await mostRecentBackupTimestamp(configManager, "operator");

    // ── Step 2: filters.yaml seeded rules ──────────────────────────────────

    const mutedKeywordsAdded: string[] = [];
    const filterOutAdded: string[] = [];
    const interestsUpserted: string[] = [];

    const step2 = await configManager.update("filters", (draft) => {
        const f = draft as FiltersConfig;

        const muted = mergeStringSet(f.layer1.muted_keywords, profile.blocked_patterns);
        f.layer1.muted_keywords = muted.result;
        mutedKeywordsAdded.push(...muted.added);

        const categories = mergeStringSet(
            f.layer2.categories.filter_out,
            profile.anti_preferences,
        );
        f.layer2.categories.filter_out = categories.result;
        filterOutAdded.push(...categories.added);

        const interests = mergeInterestsRecord(f.layer3.interests, profile.topics);
        f.layer3.interests = interests.result;
        interestsUpserted.push(...interests.upsertedKeys);

        return f;
    });

    if (!step2.success) {
        // Rollback step 1 — best effort; operator sees the pre-step-1 state.
        if (operatorBackupTs1) {
            await configManager.rollback("operator", operatorBackupTs1);
        }
        return { kind: "validation_error", message: `filters.yaml step 2: ${step2.error}` };
    }

    const filtersBackupTs = await mostRecentBackupTimestamp(configManager, "filters");

    // ── Step 3: DB transaction — source_priorities + onboarding_seeds ──────

    const sourceIdsInserted: number[] = [];
    let dbError: Error | null = null;

    try {
        const rawDb = db.getRawDb();
        const tx = rawDb.transaction(() => {
            // Seeds are tagged against the primary archetype_id only —
            // UNIQUE(kind, key) on onboarding_seeds means one (kind, key)
            // can carry only one archetype tag. Reset's wipe_seeds iterates
            // the full archetype_ids array but only the primary returns rows.
            for (const src of profile.preferred_sources) {
                const id = db.upsertSourcePriority(src);
                sourceIdsInserted.push(id);
                db.insertOnboardingSeed(
                    "source_priority",
                    String(id),
                    primaryArchetypeId,
                );
            }
            for (const kw of mutedKeywordsAdded) {
                db.insertOnboardingSeed(
                    "l1_muted_keyword",
                    kw,
                    primaryArchetypeId,
                );
            }
            for (const cat of filterOutAdded) {
                db.insertOnboardingSeed(
                    "l2_filter_out_category",
                    cat,
                    primaryArchetypeId,
                );
            }
            for (const key of interestsUpserted) {
                db.insertOnboardingSeed(
                    "l3_interest_key",
                    key,
                    primaryArchetypeId,
                );
            }
        });
        tx();
    } catch (err) {
        dbError = err instanceof Error ? err : new Error(String(err));
    }

    if (dbError) {
        // Rollback steps 2 + 1 in reverse order
        if (filtersBackupTs) {
            await configManager.rollback("filters", filtersBackupTs);
        }
        if (operatorBackupTs1) {
            await configManager.rollback("operator", operatorBackupTs1);
        }
        return {
            kind: "validation_error",
            message: `DB step 3 failed: ${dbError.message}`,
        };
    }

    // ── Step 4: operator.yaml completion flag ─────────────────────────────

    const step4 = await configManager.update("operator", (draft) => {
        const op = draft as OperatorConfig;
        op.onboarding.completed_at = new Date().toISOString();
        op.onboarding.archetype_ids = archetypeIds;
        op.onboarding.archetype_id = primaryArchetypeId;
        op.onboarding.path = profile.path ?? null;
        return op;
    });

    const seededCounts: ApplyResult["seeded_counts"] = {
        interests: interestsUpserted.length,
        muted_keywords: mutedKeywordsAdded.length,
        filter_out_categories: filterOutAdded.length,
        source_priorities: sourceIdsInserted.length,
    };

    if (!step4.success) {
        // Step 4 is recoverable — the DB + filters are applied; only the
        // completion flag is unset. Re-applying the same profile is a no-op
        // thanks to mergeStringSet dedup + UNIQUE constraints, so the
        // operator's retry is safe.
        return {
            kind: "partial",
            message: `Seeds applied, but completion flag not set: ${step4.error}. Retry is idempotent.`,
            seeded_counts: seededCounts,
        };
    }

    const operatorBackupTs2 = await mostRecentBackupTimestamp(configManager, "operator");

    audit.log("operator", "onboarding.completed", archetypeIdsLabel, {
        archetype_ids: archetypeIds,
        path: profile.path ?? null,
        seeded_counts: seededCounts,
        pii_warnings_count: piiWarnings.length,
        values_validator_rejections: rejectionsCount,
        operator_backup_ts: operatorBackupTs2,
        filters_backup_ts: filtersBackupTs,
    });

    const result: ApplyResult = {
        ok: true,
        operator_yaml_path: path.join(configDir, "operator.yaml"),
        filters_yaml_path: path.join(configDir, "filters.yaml"),
        operator_backup_timestamp: operatorBackupTs2,
        filters_backup_timestamp: filtersBackupTs,
        seeded_counts: seededCounts,
        pii_warnings: piiWarnings,
        values_validator_rejections: rejectionsCount,
    };
    return { kind: "ok", result };
}

/**
 * Surgical wipe — deletes every filter/DB row tagged to any of the given
 * archetypes, then clears the completion flag. Manual edits (rows without
 * an onboarding_seed pointer) are preserved.
 *
 * Multi-category profiles store seeds tagged with every archetype_id in the
 * apply call; this function de-duplicates wipe targets across all IDs so the
 * caller doesn't see double-counting on overlapping seeds.
 *
 * Called by POST /onboarding/reset?wipe_seeds=true.
 */
export async function resetOnboarding(
    archetypeIds: string[],
    wipeSeeds: boolean,
    deps: ApplierDeps,
): Promise<{ ok: true; wiped_counts?: Record<string, number> }> {
    const { configManager, db, audit } = deps;
    const archetypeIdsLabel =
        archetypeIds.length > 0 ? archetypeIds.join(",") : "unknown";

    // Always clear the flag — that's the minimum reset
    await configManager.update("operator", (draft) => {
        const op = draft as OperatorConfig;
        op.onboarding.completed_at = null;
        op.onboarding.archetype_ids = [];
        op.onboarding.archetype_id = null;
        op.onboarding.path = null;
        return op;
    });

    if (!wipeSeeds || archetypeIds.length === 0) {
        audit.log("operator", "onboarding.reset", archetypeIdsLabel, {
            prev_archetype_ids: archetypeIds,
            wipe_seeds: wipeSeeds,
        });
        return { ok: true };
    }

    const wipedCounts: Record<string, number> = {
        l1_muted_keyword: 0,
        l2_filter_out_category: 0,
        l3_interest_key: 0,
        source_priority: 0,
    };

    const keywordsToRemove = new Set<string>();
    const categoriesToRemove = new Set<string>();
    const interestsToRemove = new Set<string>();
    const sourceIdsToDelete = new Set<number>();

    for (const aid of archetypeIds) {
        const seeds = db.getOnboardingSeedsByArchetype(aid);
        for (const seed of seeds) {
            switch (seed.kind) {
                case "l1_muted_keyword":
                    keywordsToRemove.add(seed.key);
                    break;
                case "l2_filter_out_category":
                    categoriesToRemove.add(seed.key);
                    break;
                case "l3_interest_key":
                    interestsToRemove.add(seed.key);
                    break;
                case "source_priority":
                    sourceIdsToDelete.add(Number(seed.key));
                    break;
            }
        }
    }

    if (keywordsToRemove.size > 0 || categoriesToRemove.size > 0 || interestsToRemove.size > 0) {
        await configManager.update("filters", (draft) => {
            const f = draft as FiltersConfig;
            f.layer1.muted_keywords = f.layer1.muted_keywords.filter((k) => !keywordsToRemove.has(k));
            f.layer2.categories.filter_out = f.layer2.categories.filter_out.filter(
                (c) => !categoriesToRemove.has(c),
            );
            for (const key of interestsToRemove) {
                delete f.layer3.interests[key];
            }
            return f;
        });
        wipedCounts.l1_muted_keyword = keywordsToRemove.size;
        wipedCounts.l2_filter_out_category = categoriesToRemove.size;
        wipedCounts.l3_interest_key = interestsToRemove.size;
    }

    for (const id of sourceIdsToDelete) {
        if (db.deleteSourcePriorityById(id)) {
            wipedCounts.source_priority += 1;
        }
    }

    for (const aid of archetypeIds) {
        db.deleteOnboardingSeedsByArchetype(aid);
    }

    audit.log("operator", "onboarding.reset", archetypeIdsLabel, {
        prev_archetype_ids: archetypeIds,
        wipe_seeds: true,
        wiped_counts: wipedCounts,
    });

    return { ok: true, wiped_counts: wipedCounts };
}

// Re-export Zod type so server routes can import alongside applier.
export type { ResolvedProfile, ApplyResult } from "./schema.js";
export const _zod = z; // keep z import alive for future evolving payloads
