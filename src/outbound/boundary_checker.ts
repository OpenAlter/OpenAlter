// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 11 Module 1 — Boundary Checker
 * @module outbound/boundary_checker
 *
 * Two-layer boundary checking:
 * - Layer 1: Keyword matching (fast, deterministic)
 * - Layer 2: LLM semantic check (slow, nuanced, optional — requires Ollama)
 *
 * Confidence thresholds:
 * - > 0.8 + violated → HARD BLOCK
 * - 0.5-0.8 + violated → SOFT WARNING
 * - < 0.5 + violated → LOG ONLY (false positive)
 * - boundary respected → PASS
 */

import type { BoundaryCheckResult } from './types.js';
import type { OllamaClient } from '../llm/ollama_client.js';

// ============================================================================
// Keyword Extraction
// ============================================================================

/**
 * Extract meaningful keywords from ethical boundary strings.
 * E.g., "Žádný obsah normalizující násilí na dětech" → ["násilí na dětech"]
 * Returns lowercase keywords for case-insensitive matching.
 */
function extractKeywords(boundaries: string[]): string[] {
    const stopWords = new Set([
        'žádný', 'žádné', 'žádná', 'obsah', 'komentáře', 'komentář',
        'nikdy', 'never', 'no', 'any', 'the', 'a', 'an', 'of', 'in',
        'normalizující', 'propagující', 'podporující', 'content', 'that',
        'promotes', 'normalizes', 'supports', 'about', 'do', 'not',
    ]);

    const keywords: string[] = [];
    for (const boundary of boundaries) {
        // Add the full boundary text as a keyword (lowercased)
        keywords.push(boundary.toLowerCase());

        // Also extract significant phrases (3+ chars, not stop words)
        const words = boundary.toLowerCase().split(/\s+/);
        const significant = words.filter(w => w.length >= 3 && !stopWords.has(w));
        if (significant.length > 0) {
            keywords.push(significant.join(' '));
        }
    }
    return keywords;
}

// ============================================================================
// Layer 1: Keyword Matching
// ============================================================================

/**
 * Fast, deterministic keyword matching against ethical boundaries.
 * Returns block with confidence 0.9 on match, pass with confidence 1.0 on no match.
 */
export function checkKeywords(text: string, boundaries: string[]): BoundaryCheckResult {
    if (boundaries.length === 0) {
        return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
    }

    const normalizedText = text.toLowerCase();
    const keywords = extractKeywords(boundaries);

    for (let i = 0; i < keywords.length; i++) {
        if (normalizedText.includes(keywords[i])) {
            // Find which original boundary was matched
            const boundaryIndex = Math.min(Math.floor(i / 2), boundaries.length - 1);
            return {
                result: 'block',
                violated_boundary: boundaries[boundaryIndex],
                confidence: 0.9,
                suggestion: 'Content matches a keyword from ethical boundaries. Review before sending.',
            };
        }
    }

    return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
}

// ============================================================================
// Layer 2: LLM Semantic Check
// ============================================================================

/**
 * LLM-based semantic boundary check. Optional — requires Ollama client.
 * Returns pass if Ollama is unavailable or call fails (graceful degradation).
 */
export async function checkSemantic(
    text: string,
    boundaries: string[],
    ollama: OllamaClient | null,
): Promise<BoundaryCheckResult> {
    if (!ollama || boundaries.length === 0) {
        return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
    }

    try {
        const boundaryList = boundaries.map((b, i) => `${i + 1}. ${b}`).join('\n');
        const systemPrompt = `You are a content boundary checker. Analyze text against ethical boundaries.
Return JSON: {"violated": boolean, "boundary_index": number|null, "confidence": number, "reason": string}
Boundaries:
${boundaryList}`;

        const response = await ollama.chat({
            model: 'llama3.2:3b',
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: `Check this text:\n${text.slice(0, 1000)}` },
            ],
            format: 'json',
            stream: false as const,
            options: { temperature: 0.1, num_predict: 200 },
        });

        const parsed = JSON.parse(response.message.content) as {
            violated?: boolean;
            boundary_index?: number | null;
            confidence?: number;
            reason?: string;
        };

        if (parsed.violated && parsed.confidence != null) {
            const boundaryIdx = (parsed.boundary_index ?? 1) - 1;
            const violatedBoundary = boundaries[boundaryIdx] ?? boundaries[0];
            const confidence = Math.max(0, Math.min(1, parsed.confidence));

            // Apply confidence thresholds
            let result: 'block' | 'warn' | 'pass';
            if (confidence > 0.8) {
                result = 'block';
            } else if (confidence >= 0.5) {
                result = 'warn';
            } else {
                result = 'pass'; // Low confidence = possible false positive
            }

            return {
                result,
                violated_boundary: violatedBoundary,
                confidence,
                suggestion: parsed.reason ?? 'LLM detected potential boundary violation.',
            };
        }

        return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
    } catch {
        // Graceful degradation: LLM failure = pass (keyword check is primary)
        return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
    }
}

// ============================================================================
// Combined Boundary Check
// ============================================================================

/**
 * Combined boundary check: keyword first, then LLM semantic (if available).
 * Keyword block takes precedence over LLM result.
 */
export async function checkBoundaries(
    text: string,
    ethicalBoundaries: string[],
    ollama: OllamaClient | null,
): Promise<BoundaryCheckResult> {
    // Skip if no boundaries configured
    if (ethicalBoundaries.length === 0) {
        return { result: 'pass', violated_boundary: null, confidence: 1.0, suggestion: null };
    }

    // Layer 1: Fast keyword check
    const keywordResult = checkKeywords(text, ethicalBoundaries);
    if (keywordResult.result === 'block') {
        return keywordResult; // Keyword match = definitive block
    }

    // Layer 2: LLM semantic check (only if Ollama available)
    const semanticResult = await checkSemantic(text, ethicalBoundaries, ollama);
    return semanticResult;
}
