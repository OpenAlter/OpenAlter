// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 — Pipeline module barrel export.
 *
 * @module pipeline
 */

export {
    filterL1,
    checkBlocklist,
    checkLanguage,
    generateEmbedding,
    checkDedup,
    cosineSimilarity,
    ISO_639_3_TO_1,
    type L1Config,
    type L1Dependencies,
    type L1FilterReason,
    type L1PostResult,
    type L1FilterResult,
} from "./l1_filter.js";

// L2 Processor
export {
    processL2,
    callWithRetry,
    supportsStructuredOutputs,
    L2_PASS_CATEGORIES,
    L2_FILTER_CATEGORIES,
    type L2ProcessorConfig,
    type L2Dependencies,
    type L2PostResult,
    type L2ProcessorResult,
} from "./l2_processor.js";

// L3 Processor
export {
    processL3,
    type L3ProcessorConfig,
    type L3Dependencies,
    type L2PassedPost,
    type L3PostResult,
    type L3ProcessorResult,
} from "./l3_processor.js";

// Orchestrator (Module 8)
export {
    runCycle,
    buildPipelineConfig,
    type PipelineConfig,
    type PipelineDependencies,
    type CycleResult,
    type CycleStats,
} from "./orchestrator.js";

// Anomaly Detector (Module 9)
export {
    detectAnomalies,
    computeMean,
    computeStdDev,
    checkStatisticalAnomaly,
    MIN_HISTORY_CYCLES,
    Z_SCORE_THRESHOLD,
    LOW_CONFIDENCE_THRESHOLD_PCT,
    LOW_CONFIDENCE_CUTOFF,
    UNPROCESSED_SPIKE_THRESHOLD,
    RETRY_SPIKE_THRESHOLD,
    type AnomalyInput,
    type Anomaly,
    type AnomalyType,
    type AnomalySeverity,
    type StatResult,
} from "./anomaly_detector.js";
