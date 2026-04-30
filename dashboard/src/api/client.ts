// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 3+10 Dashboard — API Client
 */

import type {
    ApiResponse,
    PaginatedResponse,
    FeedPost,
    PostDetail,
    QuarantineResponse,
    SystemStatus,
    SchedulerStatus,
    CycleHistoryEntry,
    AnomalyEntry,
    AuditResponse,
    ValuesStatus,
    CredentialSummary,
    TwitterReauthStatus,
    OutboundQueueEntry,
    OutboundStatus,
    ApproveResult,
    EditResult,
} from '../types/api';
import type { ScraperStatusData } from '../hooks/useScraperStatus';

// ═══════════════════════════════════════════════════════════════
// ApiError
// ═══════════════════════════════════════════════════════════════

export class ApiError extends Error {
    readonly status: number;
    constructor(
        status: number,
        message: string,
    ) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
    }
}

// ═══════════════════════════════════════════════════════════════
// ApiClient
// ═══════════════════════════════════════════════════════════════

export class ApiClient {
    private token: string;
    constructor(token: string) {
        this.token = token;
    }

    async request<T>(
        path: string,
        options: RequestInit = {},
    ): Promise<T> {
        const res = await fetch(path, {
            ...options,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.token}`,
                ...options.headers,
            },
        });

        if (!res.ok) {
            let msg = `HTTP ${res.status}`;
            try {
                const body = (await res.json()) as { error?: string };
                if (body.error) msg = body.error;
            } catch {
                /* ignore parse error */
            }
            throw new ApiError(res.status, msg);
        }

        return res.json() as Promise<T>;
    }

    // ── Health ──────────────────────────────────────────────

    async healthCheck(): Promise<{ status: string }> {
        return this.request('/health');
    }

    // ── Feed (Module 4) ────────────────────────────────────

    async getFeed(params?: {
        page?: number;
        limit?: number;
        sort?: string;
    }): Promise<PaginatedResponse<FeedPost>> {
        const qs = new URLSearchParams();
        if (params?.page) qs.set('page', String(params.page));
        if (params?.limit) qs.set('limit', String(params.limit));
        if (params?.sort) qs.set('sort', params.sort);
        const query = qs.toString();
        return this.request(`/api/v1/feed${query ? `?${query}` : ''}`);
    }

    async getPost(id: string): Promise<ApiResponse<PostDetail>> {
        return this.request(`/api/v1/feed/${encodeURIComponent(id)}`);
    }

    async submitFeedback(
        postId: string,
        action: 'approve' | 'reject',
        note?: string,
    ): Promise<ApiResponse<{ message: string }>> {
        return this.request(`/api/v1/feed/${encodeURIComponent(postId)}/feedback`, {
            method: 'POST',
            body: JSON.stringify({ action, note }),
        });
    }

    // ── Quarantine (Shell 10) ──────────────────────────────

    async getQuarantine(params?: {
        page?: number;
        per_page?: number;
        tab?: string;
        filter_level?: string;
        reason?: string;
        rescued?: string;
        sort?: string;
        // Legacy compat
        limit?: number;
    }): Promise<QuarantineResponse> {
        const qs = new URLSearchParams();
        if (params?.page) qs.set('page', String(params.page));
        if (params?.per_page) qs.set('per_page', String(params.per_page));
        if (params?.limit) qs.set('per_page', String(params.limit));
        if (params?.tab) qs.set('tab', params.tab);
        if (params?.filter_level) qs.set('filter_level', params.filter_level);
        if (params?.reason) qs.set('reason', params.reason);
        if (params?.rescued) qs.set('rescued', params.rescued);
        if (params?.sort) qs.set('sort', params.sort);
        const query = qs.toString();
        return this.request(`/api/v1/quarantine${query ? `?${query}` : ''}`);
    }

    async rescuePost(id: number): Promise<ApiResponse<{ rescued: boolean; post_id: string; feedback_created: boolean }>> {
        return this.request(`/api/v1/quarantine/${id}/rescue`, {
            method: 'POST',
        });
    }

    async getQuarantineBadge(): Promise<ApiResponse<{ count: number }>> {
        return this.request('/api/v1/quarantine/badge');
    }

    // ── System (Module 5+8) ──────────────────────────────────

    async getSystemStatus(): Promise<ApiResponse<SystemStatus>> {
        return this.request('/api/v1/system/status');
    }

    async getValuesStatus(): Promise<ValuesStatus> {
        return this.request('/api/v1/values');
    }

    async getCycleHistory(limit?: number): Promise<ApiResponse<CycleHistoryEntry[]>> {
        const qs = limit ? `?limit=${limit}` : '';
        return this.request(`/api/v1/system/cycles${qs}`);
    }

    async getAnomalies(limit?: number): Promise<ApiResponse<AnomalyEntry[]>> {
        const qs = limit ? `?limit=${limit}` : '';
        return this.request(`/api/v1/system/anomalies${qs}`);
    }

    // ── Scheduler (Module 5) ───────────────────────────────

    async getSchedulerStatus(): Promise<ApiResponse<SchedulerStatus>> {
        return this.request('/api/v1/scheduler/status');
    }

    async startScheduler(): Promise<ApiResponse<{ message: string }>> {
        return this.request('/api/v1/scheduler/start', { method: 'POST' });
    }

    async stopScheduler(): Promise<ApiResponse<{ message: string }>> {
        return this.request('/api/v1/scheduler/stop', { method: 'POST' });
    }

    async triggerCycle(): Promise<ApiResponse<{ message: string }>> {
        return this.request('/api/v1/scheduler/trigger', { method: 'POST' });
    }

    async pauseScheduler(): Promise<ApiResponse<{ message: string }>> {
        return this.request('/api/v1/scheduler/pause', { method: 'POST' });
    }

    async resumeScheduler(): Promise<ApiResponse<{ message: string }>> {
        return this.request('/api/v1/scheduler/resume', { method: 'POST' });
    }

    // ── Audit (Module 5) ───────────────────────────────────

    async getAuditLog(params?: {
        offset?: number;
        limit?: number;
        action?: string;
    }): Promise<AuditResponse> {
        const qs = new URLSearchParams();
        if (params?.offset !== undefined) qs.set('offset', String(params.offset));
        if (params?.limit !== undefined) qs.set('limit', String(params.limit));
        if (params?.action) qs.set('action', params.action);
        const query = qs.toString();
        return this.request(`/api/v1/audit${query ? `?${query}` : ''}`);
    }

    // ── Credentials (Shell 12) ─────────────────────────────

    async getCredentials(): Promise<CredentialSummary[]> {
        return this.request('/api/v1/credentials');
    }

    async getCredentialStatus(id: string): Promise<{ status: string }> {
        return this.request(`/api/v1/credentials/${encodeURIComponent(id)}/status`);
    }

    async startTwitterReauth(): Promise<{ started: boolean; message: string }> {
        return this.request('/api/v1/credentials/twitter/reauth', {
            method: 'POST',
        });
    }

    async getTwitterReauthStatus(): Promise<TwitterReauthStatus> {
        return this.request('/api/v1/credentials/twitter/reauth/status');
    }

    async addLlmKey(provider: 'anthropic' | 'openai', key: string): Promise<{ message: string }> {
        return this.request('/api/v1/credentials/llm', {
            method: 'POST',
            body: JSON.stringify({ provider, key }),
        });
    }

    async revokeCredential(id: string): Promise<void> {
        await this.request(`/api/v1/credentials/${encodeURIComponent(id)}`, {
            method: 'DELETE',
        });
    }

    // ── Outbound Queue (Shell 13) ──────────────────────────

    async getOutboundPending(): Promise<OutboundQueueEntry[]> {
        return this.request('/api/v1/outbound');
    }

    async getOutboundHistory(): Promise<OutboundQueueEntry[]> {
        return this.request('/api/v1/outbound/history');
    }

    async getOutboundStatus(): Promise<OutboundStatus> {
        return this.request('/api/v1/outbound/status');
    }

    async approveOutbound(id: number, textHash: string): Promise<ApproveResult> {
        return this.request(`/api/v1/outbound/${id}/approve`, {
            method: 'POST',
            body: JSON.stringify({ text_hash: textHash }),
        });
    }

    async editOutbound(id: number, text: string): Promise<EditResult> {
        return this.request(`/api/v1/outbound/${id}/edit`, {
            method: 'POST',
            body: JSON.stringify({ text }),
        });
    }

    async discardOutbound(id: number): Promise<void> {
        await this.request(`/api/v1/outbound/${id}/discard`, {
            method: 'POST',
        });
    }

    async killSwitchOutbound(): Promise<{ discarded_count: number }> {
        return this.request('/api/v1/outbound/kill-switch', {
            method: 'POST',
        });
    }

    // ── Scraper Status (Shell 14) ──────────────────────────

    async getScraperStatus(): Promise<ScraperStatusData> {
        return this.request('/api/v1/scraper/status');
    }

    // ── Setup Status (Shell 15) ────────────────────────────

    async getSetupStatus(): Promise<{ needsTwitterAuth: boolean; needsFirstCycle: boolean; complete: boolean }> {
        // Public endpoint — no auth required, use raw fetch
        const res = await fetch('/api/v1/setup/status');
        if (!res.ok) throw new ApiError(res.status, 'Setup status unavailable');
        return res.json() as Promise<{ needsTwitterAuth: boolean; needsFirstCycle: boolean; complete: boolean }>;
    }

    // ── Config editor (Shell 16) ───────────────────────────

    async getConfig(): Promise<ConfigResponse> {
        return this.request('/api/v1/config');
    }

    async patchConfig(path: string, value: unknown): Promise<ConfigPatchResult> {
        return this.request('/api/v1/config', {
            method: 'PATCH',
            body: JSON.stringify({ path, value }),
        });
    }

    async getRuntimeMode(): Promise<RuntimeMode> {
        return this.request('/api/v1/config/runtime-mode');
    }

    async restartServer(): Promise<{ ok: boolean; mode?: RuntimeMode }> {
        return this.request('/api/v1/config/restart', { method: 'POST' });
    }

    // ── Mobile bridge (Shell 16) ───────────────────────────

    async listMobileDevices(): Promise<MobileDevice[]> {
        const res = await this.request<{ data: MobileDevice[] }>('/api/v1/mobile/devices');
        return res.data;
    }

    async revokeMobileDevice(id: string): Promise<void> {
        await this.request(`/api/v1/mobile/devices/${encodeURIComponent(id)}`, {
            method: 'DELETE',
        });
    }

    async rotateMobileDevice(id: string): Promise<PairingWindowOpenResponse> {
        return this.request(`/api/v1/mobile/devices/${encodeURIComponent(id)}/rotate`, {
            method: 'POST',
            body: JSON.stringify({}),
        });
    }

    async openPairingWindow(
        mode: 'new',
        deviceName: string,
    ): Promise<PairingWindowOpenResponse> {
        return this.request('/api/v1/mobile/pairing-window', {
            method: 'POST',
            body: JSON.stringify({ mode, deviceName }),
        });
    }

    async cancelPairingWindow(): Promise<void> {
        await this.request('/api/v1/mobile/pairing-window', { method: 'DELETE' });
    }

    async getPairingWindowStatus(): Promise<PairingWindowStatus> {
        return this.request('/api/v1/mobile/pairing-window/status');
    }

    async mobileSelfCheck(): Promise<MobileSelfCheckResult> {
        return this.request('/api/v1/mobile/self-check');
    }

    // ── Filters editor (Shell 16) ──────────────────────────

    async getInterests(): Promise<{ interests: Record<string, Interest> }> {
        return this.request('/api/v1/filters/interests');
    }

    async putInterest(name: string, interest: Interest): Promise<{ ok: boolean; name: string; interest: Interest }> {
        return this.request(`/api/v1/filters/interests/${encodeURIComponent(name)}`, {
            method: 'PUT',
            body: JSON.stringify(interest),
        });
    }

    async deleteInterest(name: string): Promise<{ ok: boolean }> {
        return this.request(`/api/v1/filters/interests/${encodeURIComponent(name)}`, {
            method: 'DELETE',
        });
    }

    async dryRunFilter(body: { text: string; author?: string; lang?: string }): Promise<DryRunResult> {
        return this.request('/api/v1/filters/dry-run', {
            method: 'POST',
            body: JSON.stringify(body),
        });
    }

    // ── Shell 17 Onboarding ─────────────────────────────────

    async listArchetypes(): Promise<{ archetypes: Archetype[] }> {
        return this.request('/api/v1/onboarding/archetypes');
    }

    async applyOnboarding(profile: ResolvedProfile): Promise<ApplyResult> {
        return this.request('/api/v1/onboarding/apply', {
            method: 'POST',
            body: JSON.stringify(profile),
        });
    }

    async resetOnboarding(opts: { wipeSeeds?: boolean } = {}): Promise<{ ok: true; wiped_counts?: Record<string, number> }> {
        const query = opts.wipeSeeds ? '?wipe_seeds=true' : '';
        return this.request(`/api/v1/onboarding/reset${query}`, {
            method: 'POST',
            body: JSON.stringify({}),
        });
    }

    async validateImport(yaml: string): Promise<ImportedYamlValidationResult> {
        return this.request('/api/v1/onboarding/validate-import', {
            method: 'POST',
            body: JSON.stringify({ yaml }),
        });
    }
}

// ═══════════════════════════════════════════════════════════════
// Shell 16 — Config editor + mobile bridge types
// ═══════════════════════════════════════════════════════════════

export interface AllowlistEntry {
    path: string;
    label: string;
    description?: string;
    placeholder?: string;
    section: 'mobile' | 'scheduler' | 'engagement' | 'performance' | 'ollama' | 'identity' | 'filters' | 'scraper';
    kind: 'bool' | 'int' | 'float' | 'string' | 'enum' | 'string[]' | 'enum[]';
    unit?: string;
    min?: number;
    max?: number;
    maxItemLength?: number;
    maxItems?: number;
    lowercase?: boolean;
    enumValues?: readonly string[];
    restartRequired: boolean;
}

export interface ConfigResponse {
    entries: AllowlistEntry[];
    values: Record<string, unknown>;
}

export interface ConfigPatchResult {
    ok: boolean;
    warnings?: string[];
    restartRequired?: boolean;
    error?: string;
    message?: string;
    reason?: string;
}

export type RuntimeMode =
    | { kind: 'docker-prod'; canRestart: true }
    | { kind: 'host-prod-unsupervised'; canRestart: false; reason: string }
    | { kind: 'dev'; canRestart: false; reason: string };

export interface MobileDevice {
    id: string;
    device_name: string;
    token_prefix: string;
    scopes: string[];
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
    expires_at: string | null;
    rotation_pending: boolean;
}

export interface PairingWindowOpenResponse {
    code: string;
    expiresAt: string;
}

export type PairingWindowStatus =
    | { active: false }
    | {
          active: true;
          expiresAt: string;
          mode: 'new' | 'rotate';
          attemptsRemaining: number;
      };

// ── Filters editor (Shell 16) ────────────────────────────────

export interface Interest {
    description: string;
    weight: number;
    keywords: string[];
}

export interface DryRunL1 {
    passed: boolean;
    reason?: 'blocklist_account' | 'blocklist_keyword' | 'language';
    language?: string;
    dedupSkipped: true;
}

export interface DryRunL2 {
    attempted: boolean;
    passed: boolean;
    category?: string;
    sentiment?: number;
    confidence?: number;
    error?: string;
}

export interface DryRunL3 {
    attempted: boolean;
    scored: boolean;
    relevance?: number;
    summary?: string;
    reason?: string;
    ragSkipped: true;
    error?: string;
}

export type DryRunVerdict = 'shown' | 'quarantined' | 'dropped_l1' | 'dropped_l2' | 'errored';

export interface DryRunResult {
    l1: DryRunL1;
    l2: DryRunL2;
    l3: DryRunL3;
    verdict: DryRunVerdict;
    elapsedMs: number;
}

export type MobileSelfCheckResult =
    | { ok: true; address: string; latencyMs: number; probedAt: string }
    | {
          ok: false;
          reason: 'mobile_disabled' | 'timeout' | 'connect_error' | 'http_error';
          address?: string;
          status?: number;
          error?: string;
          latencyMs?: number;
          probedAt?: string;
      };

// ═══════════════════════════════════════════════════════════════
// Shell 17 — Onboarding wizard types
// ═══════════════════════════════════════════════════════════════

export interface ArchetypeTopic {
    id: string;
    description: string;
    weight: number;
    keywords: string[];
}

export interface ArchetypeSource {
    platform: string;
    source_type: 'account' | 'list';
    source_id: string;
    name: string;
    priority: 'high' | 'medium' | 'low' | 'never_filter';
    boost: number;
}

export interface Archetype {
    id: string;
    display_name: string;
    icon: string;
    description: string;
    persona: string;
    topics: ArchetypeTopic[];
    anti_preferences: string[];
    preferred_sources: ArchetypeSource[];
    blocked_patterns: string[];
    tone: 'serious' | 'casual' | 'technical' | 'mixed';
}

export interface ResolvedProfile {
    /**
     * Multi-archetype: 1+ IDs. Path A → ['blank']. Path B →
     * ['imported-chatgpt'|'imported-claude'|'imported-other']. Path C →
     * one or more category IDs.
     */
    archetype_ids: string[];
    /** @deprecated Server fills this from archetype_ids[0] on apply. */
    archetype_id?: string;
    identity_name?: string;
    self_description: string;
    topics: ArchetypeTopic[];
    anti_preferences: string[];
    preferred_sources: ArchetypeSource[];
    blocked_patterns: string[];
    tone: 'serious' | 'casual' | 'technical' | 'mixed';
    /** Diagnostic — which path produced this profile. */
    path?: 'A' | 'B' | 'C';
    /** Path B import metadata. Present iff path === 'B'. */
    import_meta?: {
        source_label: 'chatgpt' | 'claude' | 'other';
        schema_version: 1;
    };
    /**
     * Server merges these into operator.yaml::identity.values.epistemic
     * via the Values Engine seed path. Path B sources them from the
     * imported red_flags list (max 10, free strings).
     */
    epistemic_seeds?: string[];
}

/** Path B import source label — selected by the operator in Step 1B. */
export type ImportSourceLabel = 'chatgpt' | 'claude' | 'other';

/**
 * Path B paste payload — the operator's ChatGPT/Claude output, parsed
 * client-side and validated server-side via POST /onboarding/validate-import.
 * Field names mirror docs/path-b-prompt.md.
 */
export interface ImportedYaml {
    schema_version: 1;
    interests: { topic: string; weight: number }[];
    avoid: string[];
    tone: 'serious' | 'casual' | 'technical' | 'mixed';
    suggested_sources: { handle: string; platform: string }[];
    blocked_patterns: string[];
    red_flags: string[];
}

export interface ImportedYamlValidationResult {
    ok: boolean;
    cleaned?: ImportedYaml;
    /** Number of fields stripped because they matched FORBIDDEN_PATTERNS. */
    scrubbed_count: number;
    /** Number of strings truncated to the 200-char limit. */
    truncated_count: number;
    parse_error?: string;
}

export interface ApplyResult {
    ok: true;
    operator_yaml_path: string;
    filters_yaml_path: string;
    operator_backup_timestamp: string | null;
    filters_backup_timestamp: string | null;
    seeded_counts: {
        interests: number;
        muted_keywords: number;
        filter_out_categories: number;
        source_priorities: number;
    };
    pii_warnings: string[];
    values_validator_rejections: number;
}

// ═══════════════════════════════════════════════════════════════
// Singleton
// ═══════════════════════════════════════════════════════════════

let instance: ApiClient | null = null;

export function initApiClient(token: string): ApiClient {
    instance = new ApiClient(token);
    return instance;
}

export function getApiClient(): ApiClient {
    if (!instance) throw new Error('ApiClient not initialized. Call initApiClient(token) first.');
    return instance;
}
