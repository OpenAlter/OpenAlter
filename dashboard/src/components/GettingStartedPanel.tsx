// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

import { Rocket, Twitter, Play, Compass } from 'lucide-react';
import { useSetupStatus } from '../hooks/useSetupStatus';

export default function GettingStartedPanel() {
    const { status, loading } = useSetupStatus();

    // Hidden when loading, unavailable, or setup complete
    if (loading || !status || status.complete) return null;

    const steps = [
        {
            done: !status.needsTwitterAuth,
            icon: <Twitter className="w-4 h-4" />,
            label: 'Sign in to Twitter',
            detail: 'Go to Credentials → Re-authenticate Twitter',
        },
        {
            done: !status.needsValues,
            icon: <Compass className="w-4 h-4" />,
            label: 'Configure your operator values',
            detail: 'Settings → Identity (or config/operator.yaml). See docs/values.md for archetype prompts. Restart required.',
        },
        {
            done: !status.needsFirstCycle,
            icon: <Play className="w-4 h-4" />,
            label: 'Run the first scraping cycle',
            detail: 'Click "Trigger" in the Scheduler, or wait for the next scheduled run',
        },
    ];

    const completedCount = steps.filter(s => s.done).length;

    return (
        <div className="bg-white rounded-lg border border-blue-200 p-4 mb-6">
            {/* Header */}
            <div className="flex items-center gap-2 mb-3">
                <Rocket className="w-5 h-5 text-blue-600" />
                <h3 className="text-sm font-semibold text-gray-900">
                    Getting started — {completedCount}/{steps.length} steps done
                </h3>
            </div>

            <p className="text-xs text-gray-500 mb-3">
                OpenAlter is ready. Finish the remaining steps to start filtering your feed:
            </p>

            {/* Steps */}
            <div className="space-y-2">
                {steps.map((step, i) => (
                    <div
                        key={i}
                        className={`flex items-start gap-3 p-2 rounded-md ${
                            step.done
                                ? 'bg-green-50 text-green-700'
                                : 'bg-gray-50 text-gray-700'
                        }`}
                    >
                        <div className={`mt-0.5 ${step.done ? 'text-green-500' : 'text-gray-400'}`}>
                            {step.done ? (
                                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                </svg>
                            ) : (
                                step.icon
                            )}
                        </div>
                        <div>
                            <span className={`text-sm ${step.done ? 'line-through' : 'font-medium'}`}>
                                {step.label}
                            </span>
                            {!step.done && (
                                <p className="text-xs text-gray-400 mt-0.5">{step.detail}</p>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
