// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 6 Module 0 — Source Priority & Social Graph Types
 *
 * Types for source priorities (accounts and lists)
 * and list member cache.
 *
 * @module types/sources
 */

/** Source priority configuration */
export interface SourcePriority {
    id: number;
    platform: string;
    source_type: 'list' | 'account';
    source_id: string;
    name: string | null;
    priority: 'high' | 'medium' | 'low' | 'never_filter';
    boost: number;
    created_at: string;
}

/** Cached list member */
export interface ListMember {
    list_id: string;
    platform: string;
    member_handle: string;
    member_name: string | null;
    member_verified: boolean;
    last_refreshed: string;
}
