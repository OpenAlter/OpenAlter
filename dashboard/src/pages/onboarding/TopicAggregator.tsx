// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Path C Step 3 — review the merged topic list with sliders + drop button.
 *
 * Topics are grouped by source category. Same edit affordances as the legacy
 * Step3Topics but with category headers between groups. The cap warning
 * fires once aggregate exceeds the ResolvedProfileSchema's max(50).
 */

import type { Archetype, ArchetypeTopic } from '../../api/client';

const MAX_TOPICS = 50;

export interface TopicAggregatorProps {
    /** Selected categories — used to render group headers and to map each
     * topic back to its source category. */
    categories: Archetype[];
    topics: ArchetypeTopic[];
    onTopicsChange: (topics: ArchetypeTopic[]) => void;
}

interface TopicGroup {
    category: Archetype;
    topics: ArchetypeTopic[];
}

function groupTopicsByCategory(
    categories: Archetype[],
    topics: ArchetypeTopic[],
): { groups: TopicGroup[]; orphans: ArchetypeTopic[] } {
    // Reverse map: topic.id -> first category that owns it
    const ownerByTopicId = new Map<string, string>();
    for (const cat of categories) {
        for (const t of cat.topics) {
            if (!ownerByTopicId.has(t.id)) ownerByTopicId.set(t.id, cat.id);
        }
    }

    const groupedByCat = new Map<string, ArchetypeTopic[]>();
    const orphans: ArchetypeTopic[] = [];
    for (const t of topics) {
        const owner = ownerByTopicId.get(t.id);
        if (!owner) {
            orphans.push(t);
            continue;
        }
        if (!groupedByCat.has(owner)) groupedByCat.set(owner, []);
        groupedByCat.get(owner)!.push(t);
    }

    const groups: TopicGroup[] = [];
    for (const cat of categories) {
        const ts = groupedByCat.get(cat.id);
        if (ts && ts.length > 0) groups.push({ category: cat, topics: ts });
    }

    return { groups, orphans };
}

export function TopicAggregator({
    categories,
    topics,
    onTopicsChange,
}: TopicAggregatorProps) {
    const { groups, orphans } = groupTopicsByCategory(categories, topics);
    const totalKeywords = topics.reduce((sum, t) => sum + t.keywords.length, 0);
    const overCap = topics.length > MAX_TOPICS;

    function setWeight(id: string, w: number) {
        onTopicsChange(
            topics.map((t) => (t.id === id ? { ...t, weight: w } : t)),
        );
    }
    function remove(id: string) {
        onTopicsChange(topics.filter((t) => t.id !== id));
    }

    return (
        <div>
            <h1 className="text-2xl font-semibold text-gray-900">
                Fine-tune your topics
            </h1>
            <p className="mt-2 text-sm text-gray-600">
                These are your starting weights — pre-set so OpenAlter
                prioritizes them but doesn't tunnel-vision. Drag higher to push
                harder, lower to dial back. Drop anything that doesn't fit. You
                can adjust all of this anytime in Filters.
            </p>

            {overCap && (
                <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded text-sm text-amber-900">
                    You've got {topics.length} topics. We'll cap at {MAX_TOPICS}{' '}
                    — drop a few or pick fewer categories.
                </div>
            )}

            <div className="mt-6 space-y-6">
                {groups.map(({ category, topics: groupTopics }) => (
                    <div key={category.id}>
                        <div className="flex items-center gap-2 mb-2">
                            <span className="text-lg">{category.icon}</span>
                            <h2 className="text-sm font-medium text-gray-700">
                                {category.display_name}
                            </h2>
                            <span className="text-xs text-gray-500">
                                · {groupTopics.length}{' '}
                                {groupTopics.length === 1 ? 'topic' : 'topics'}
                            </span>
                        </div>
                        <ul className="space-y-2">
                            {groupTopics.map((t) => (
                                <TopicRow
                                    key={t.id}
                                    topic={t}
                                    onWeightChange={(w) => setWeight(t.id, w)}
                                    onRemove={() => remove(t.id)}
                                />
                            ))}
                        </ul>
                    </div>
                ))}

                {orphans.length > 0 && (
                    <div>
                        <h2 className="text-sm font-medium text-gray-700 mb-2">
                            Other
                        </h2>
                        <ul className="space-y-2">
                            {orphans.map((t) => (
                                <TopicRow
                                    key={t.id}
                                    topic={t}
                                    onWeightChange={(w) => setWeight(t.id, w)}
                                    onRemove={() => remove(t.id)}
                                />
                            ))}
                        </ul>
                    </div>
                )}
            </div>

            <p className="mt-6 text-xs text-gray-500">
                {topics.length} topics, {totalKeywords} keywords. You can add
                more later.
            </p>
        </div>
    );
}

function TopicRow({
    topic,
    onWeightChange,
    onRemove,
}: {
    topic: ArchetypeTopic;
    onWeightChange: (w: number) => void;
    onRemove: () => void;
}) {
    return (
        <li className="p-3 border border-gray-200 rounded">
            <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                    <div className="font-mono text-xs text-gray-900">
                        {topic.id}
                    </div>
                    <div className="text-sm text-gray-600 mt-0.5 line-clamp-2">
                        {topic.description}
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label="remove topic"
                    className="text-gray-400 hover:text-red-600 text-lg leading-none px-1"
                >
                    ×
                </button>
            </div>
            <div className="mt-2 flex items-center gap-2">
                <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={topic.weight}
                    onChange={(e) => onWeightChange(parseFloat(e.target.value))}
                    className="flex-1"
                />
                <span className="text-xs text-gray-700 w-10 text-right">
                    {topic.weight.toFixed(2)}
                </span>
            </div>
        </li>
    );
}
