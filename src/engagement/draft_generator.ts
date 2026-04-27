// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 13 Module 3 — Comment Draft Generator
 *
 * Step 2 of 2-step LLM pipeline: generate a reply draft in the
 * operator's voice. Returns null if draft is too long, contains
 * URLs (W4), is empty, or LLM fails.
 *
 * Never throws.
 */

import type { OllamaClient } from '../llm/ollama_client.js';
import type { ViewpointOutput } from './viewpoint_builder.js';

// ── Types ─────────────────────────────────────────────────────

export interface DraftInput {
    postText: string;
    postAuthor: string;
    viewpoint: ViewpointOutput;
    topComments: Array<{ author: string; text: string }>;
    communicationStyle: string;
}

export interface DraftOutput {
    draft: string;
    reasoning: string;
}

// W4: Regex for detecting system-generated URLs
const URL_REGEX = /https?:\/\/[^\s]+/g;

// ── generateDraft ─────────────────────────────────────────────

/**
 * Generate a draft comment in the operator's voice.
 *
 * Returns null if:
 * - Draft exceeds 280 characters
 * - Draft contains URLs (W4: no system-generated URLs)
 * - Draft is empty
 * - Any unexpected error
 *
 * Never throws.
 */
export async function generateDraft(
    input: DraftInput,
    ollama: OllamaClient,
    model: string,
): Promise<DraftOutput | null> {
    try {
        const systemPrompt = `You are drafting a reply in the operator's voice.
Communication style: ${input.communicationStyle || 'professional and measured'}
Operator viewpoint on this topic: ${input.viewpoint.viewpoint}`;

        const userPrompt = `Reply to this post by @${input.postAuthor} (max 280 characters, no URLs):
"${input.postText.slice(0, 1000)}"

Write ONLY the reply text, nothing else. No quotes, no attribution.`;

        const response = await ollama.chat({
            model,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
            ],
            stream: false,
            options: {
                temperature: 0.7,
                num_predict: 100,
            },
        });

        let draft = response.message.content.trim();

        // Remove surrounding quotes if present
        if (draft.startsWith('"') && draft.endsWith('"')) {
            draft = draft.slice(1, -1).trim();
        }

        // W4: No system-generated URLs
        if (URL_REGEX.test(draft)) return null;

        // Length checks
        if (draft.length > 280) return null;
        if (draft.length === 0) return null;

        return {
            draft,
            reasoning: input.viewpoint.viewpoint,
        };
    } catch {
        // Any error → null
        return null;
    }
}
