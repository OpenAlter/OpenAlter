// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 LLM Module — Barrel export
 *
 * @module llm
 */

// ═══════════════════════════════════════════════════════════════
// Module 3 — OllamaClient
// ═══════════════════════════════════════════════════════════════

export {
    OllamaClient,
    OllamaHttpError,
    OllamaConnectionError,
    OllamaTimeoutError,
    OllamaParseError,
} from "./ollama_client.js";

export type {
    OllamaClientConfig,
    JsonSchema,
    OllamaChatRequest,
    OllamaChatResponse,
    OllamaEmbeddingRequest,
    OllamaEmbeddingResponse,
    OllamaHealthResponse,
} from "./ollama_client.js";

// ═══════════════════════════════════════════════════════════════
// Module 4 — LLM Sanitizer
// ═══════════════════════════════════════════════════════════════

export {
    // Sanitization pipeline
    sanitizeForLlm,
    escapeXmlEntities,
    escapeCdataMarkdown,
    unicodeNFKC,
    normalizeWhitespace,
    truncate,
    // Prompt assembly
    buildL2Request,
    buildL3Request,
    // Prompt templates
    L2_SYSTEM_PROMPT,
    buildL3SystemPrompt,
    // Format schemas
    L2_FORMAT_SCHEMA,
    L3_FORMAT_SCHEMA,
} from "./sanitizer.js";

export type {
    L2RequestConfig,
    L3RequestConfig,
    InterestsConfig,
} from "./sanitizer.js";

// ═══════════════════════════════════════════════════════════════
// Module 5 — Output Validator
// ═══════════════════════════════════════════════════════════════

export {
    // Zod schemas
    L2OutputSchema,
    L3OutputSchema,
    // Validation functions
    validateL2Output,
    validateL3Output,
    parseAndValidate,
    validateL2Semantics,
    validateL3Semantics,
    crossValidateL2,
    // Prompt leak phrases
    PROMPT_LEAK_PHRASES,
} from "./output_validator.js";

export type {
    L2Output,
    L3Output,
    ValidationResult,
    SemanticIssue,
} from "./output_validator.js";
