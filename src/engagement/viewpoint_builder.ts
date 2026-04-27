// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Viewpoint Builder
 *
 * Step 1 of 2-step LLM pipeline: analyze post topic and infer
 * operator's potential viewpoint. Returns null if LLM fails,
 * JSON is invalid, or confidence < 0.5.
 *
 * Never throws.
 */

import type { OllamaClient } from '../llm/ollama_client.js';

// ── Types ─────────────────────────────────────────────────────

export interface ViewpointInput {
    postText: string;
    postAuthor: string;
    topComments: Array<{ author: string; text: string; likes: number }>;
    operatorValues: string[];
    communicationStyle: string;
    interestProfile?: string;
}

export interface ViewpointOutput {
    topic: string;
    viewpoint: string;
    confidence: number;
}

// ── buildViewpoint ────────────────────────────────────────────

/**
 * Generate operator's viewpoint on a post topic.
 *
 * Returns null if:
 * - LLM returns invalid JSON
 * - Parsed confidence < 0.5
 * - Any unexpected error (non-fatal — caller skips this post)
 *
 * Never throws.
 */
export async function buildViewpoint(
    input: ViewpointInput,
    ollama: OllamaClient,
    model: string,
): Promise<ViewpointOutput | null> {
    try {
        const systemPrompt = `You are analyzing a social media post to identify the operator's potential viewpoint. The operator's context:
Values: ${input.operatorValues.join('\n')}
Communication style: ${input.communicationStyle || '(not specified)'}${input.interestProfile ? `\nInterest profile: ${input.interestProfile}` : ''}`;

        const commentsText = input.topComments
            .slice(0, 3)
            .map((c, i) => `${i + 1}. @${c.author}: "${c.text}" (${c.likes} likes)`)
            .join('\n');

        const userPrompt = `Post by @${input.postAuthor}: "${input.postText.slice(0, 2000)}"

Top comments:
${commentsText || '(no comments)'}

Respond in JSON: { "topic": "string", "viewpoint": "string", "confidence": number }

Constraints:
- topic: 3-10 words describing the main topic
- viewpoint: 1-3 sentences describing what the operator might think
- confidence: 0.0 (operator unlikely to engage) to 1.0 (certain to engage)`;

        const response = await ollama.chat({
            model,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
            format: 'json',
            stream: false,
            options: {
                temperature: 0.3,
                num_predict: 200,
            },
        });

        const raw = response.message.content.trim();
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return null;
        }

        // Validate shape
        if (
            typeof parsed !== 'object' ||
            parsed === null ||
            typeof (parsed as Record<string, unknown>).topic !== 'string' ||
            typeof (parsed as Record<string, unknown>).viewpoint !== 'string' ||
            typeof (parsed as Record<string, unknown>).confidence !== 'number'
        ) {
            return null;
        }

        const result = parsed as ViewpointOutput;

        // Clamp confidence to 0–1
        if (result.confidence < 0 || result.confidence > 1) return null;

        // Low confidence → skip
        if (result.confidence < 0.5) return null;

        return result;
    } catch {
        // Any error (LLM connection, timeout, etc.) → null
        return null;
    }
}
