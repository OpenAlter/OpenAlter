// SPDX-FileCopyrightText: 2026 The OpenAlter Authors
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Shell 2 Module 1 — Database Manager
 *
 * Synchronous SQLite database layer using better-sqlite3.
 * Provides typed CRUD methods for all 5 pipeline tables:
 * posts, filter_results, embeddings, audit_log, cycle_metrics.
 *
 * @module storage/database
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { statSync } from "node:fs";
import type { NormalizedPost, NormalizedMedia } from "../schemas/normalized_post.js";

// ============================================================
// TYPES
// ============================================================

/** Row returned from posts table */
export interface StoredPost {
    id: string;
    platform: string;
    author_handle: string;
    author_display_name: string;
    content_text: string;
    content_lang: string | null;
    media_json: string | null;
    metrics_likes: number | null;
    metrics_reposts: number | null;
    metrics_replies: number | null;
    raw_url: string;
    created_at: string;
    scraped_at: string;
    inserted_at: string;
}

/** Input for filter results insert */
export interface FilterResult {
    post_id: string;
    cycle_id: string;
    l1_passed: number; // 0 | 1
    l1_reason: string | null;
    l2_category: string | null;
    l2_sentiment: number | null;
    l2_confidence: number | null;
    l3_relevance: number | null;
    l3_summary: string | null;
    l3_reason: string | null;
    final_status: string;
    failure_count?: number; // defaults to 0
}

/** Post joined with filter result for read queries */
export interface PostWithResult extends StoredPost {
    cycle_id: string;
    l1_passed: number;
    l1_reason: string | null;
    l2_category: string | null;
    l2_sentiment: number | null;
    l2_confidence: number | null;
    l3_relevance: number | null;
    l3_summary: string | null;
    l3_reason: string | null;
    final_status: string;
    failure_count: number;
    processed_at: string;
}

/** Input for cycle metrics */
export interface CycleMetrics {
    cycle_id: string;
    total_scraped: number;
    passed_l1: number;
    passed_l2: number;
    passed_l3: number;
    final_shown: number;
    unprocessed_count: number;
    failed_permanently_count: number;
    retry_count: number;
    validation_failure_count: number;
    l2_avg_confidence: number | null;
    l3_avg_relevance: number | null;
    processing_time_ms: number | null;
}

/** Audit log entry */
export interface AuditLogEntry {
    actor: string;
    action: string;
    target?: string;
    metadata?: string; // JSON string (already validated/serialized)
}

/** Database stats for monitoring */
export interface DatabaseStats {
    posts: number;
    filter_results: number;
    embeddings: number;
    audit_log: number;
    cycle_metrics: number;
    db_size_bytes: number;
}

// ============================================================
// SQL SCHEMA — Embedded template literal (no runtime file I/O)
// ============================================================

const SCHEMA_DDL = `
-- Normalizované posty ze scraperů
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  author_display_name TEXT NOT NULL DEFAULT '',
  content_text TEXT NOT NULL,
  content_lang TEXT,
  media_json TEXT,
  metrics_likes INTEGER,
  metrics_reposts INTEGER,
  metrics_replies INTEGER,
  raw_url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  scraped_at TEXT NOT NULL,
  inserted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK(media_json IS NULL OR json_valid(media_json))
);

-- Výsledky filtračního pipeline
CREATE TABLE IF NOT EXISTS filter_results (
  post_id TEXT PRIMARY KEY REFERENCES posts(id),
  cycle_id TEXT NOT NULL,
  l1_passed INTEGER NOT NULL,
  l1_reason TEXT,
  l2_category TEXT,
  l2_sentiment REAL,
  l2_confidence REAL,
  l3_relevance REAL,
  l3_summary TEXT,
  l3_reason TEXT,
  final_status TEXT NOT NULL,
  failure_count INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Embedding vektory pro L1 deduplikaci
CREATE TABLE IF NOT EXISTS embeddings (
  post_id TEXT PRIMARY KEY REFERENCES posts(id),
  vector BLOB NOT NULL,
  model TEXT NOT NULL DEFAULT 'nomic-embed-text',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Audit log (append-only, immutable — SI-10)
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  metadata TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK(metadata IS NULL OR json_valid(metadata))
);

-- Per-cycle metriky pro anomaly detection
CREATE TABLE IF NOT EXISTS cycle_metrics (
  cycle_id TEXT PRIMARY KEY,
  total_scraped INTEGER NOT NULL,
  passed_l1 INTEGER NOT NULL,
  passed_l2 INTEGER NOT NULL,
  passed_l3 INTEGER NOT NULL,
  final_shown INTEGER NOT NULL,
  unprocessed_count INTEGER NOT NULL DEFAULT 0,
  failed_permanently_count INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  validation_failure_count INTEGER NOT NULL DEFAULT 0,
  l2_avg_confidence REAL,
  l3_avg_relevance REAL,
  processing_time_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Indexy
CREATE INDEX IF NOT EXISTS idx_posts_platform ON posts(platform);
CREATE INDEX IF NOT EXISTS idx_posts_scraped_at ON posts(scraped_at);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at);
CREATE INDEX IF NOT EXISTS idx_filter_results_cycle ON filter_results(cycle_id);
CREATE INDEX IF NOT EXISTS idx_filter_results_status ON filter_results(final_status);
CREATE INDEX IF NOT EXISTS idx_embeddings_created ON embeddings(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
`;

// Shell 3 tables
const SHELL3_SCHEMA_DDL = `
-- Shell 3: Operator feedback on posts
CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('approve', 'reject', 'rescue')),
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(post_id),
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_feedback_post ON feedback(post_id);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);

-- Shell 3: Scheduler state persistence (key-value store)
CREATE TABLE IF NOT EXISTS scheduler_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

// Shell 4: Audit trail immutability enforcement + composite indexes
const SHELL4_SCHEMA_DDL = `
-- Shell 4 Module 0: Immutability triggers (SI-10 enforcement)
-- Prevent deletion of audit log entries
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'Audit log entries cannot be deleted');
END;

-- Prevent modification of audit log entries
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'Audit log entries cannot be modified');
END;

-- JSON validity enforcement (defense-in-depth alongside CHECK constraint)
CREATE TRIGGER IF NOT EXISTS audit_log_json_check BEFORE INSERT ON audit_log
WHEN NEW.metadata IS NOT NULL AND NOT json_valid(NEW.metadata)
BEGIN
  SELECT RAISE(ABORT, 'metadata must be valid JSON');
END;

-- Composite indexes for Dashboard audit queries (newest-first)
CREATE INDEX IF NOT EXISTS idx_audit_log_actor_created
  ON audit_log(actor, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON audit_log(action, created_at DESC);
`;

// Shell 6: RAG feedback system tables + social graph
const SHELL6_SCHEMA_DDL = `
-- Shell 6 Module 0: Operator feedback for RAG learning (separate from Shell 3 feedback)
CREATE TABLE IF NOT EXISTS operator_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id),
  feedback TEXT NOT NULL CHECK(feedback IN ('positive', 'negative')),
  l3_relevance_at_feedback REAL,
  l2_category_at_feedback TEXT,
  position_in_feed INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(post_id)
);

-- Shell 6 Module 0: Feedback embeddings for RAG vector search
CREATE TABLE IF NOT EXISTS feedback_embeddings (
  post_id TEXT PRIMARY KEY REFERENCES posts(id),
  feedback TEXT NOT NULL CHECK(feedback IN ('positive', 'negative')),
  vector BLOB NOT NULL,
  decay_weight REAL DEFAULT 1.0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Shell 6 Module 0: Interest profile (singleton row)
CREATE TABLE IF NOT EXISTS interest_profile (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK(id = 1),
  version INTEGER DEFAULT 0,
  positive_centroid BLOB,
  negative_centroid BLOB,
  total_positive INTEGER DEFAULT 0,
  total_negative INTEGER DEFAULT 0,
  top_topics TEXT,
  confidence REAL DEFAULT 0.0,
  last_updated TEXT
);

-- Shell 6 Module 0: Source priorities (social graph)
CREATE TABLE IF NOT EXISTS source_priorities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('list', 'account')),
  source_id TEXT NOT NULL,
  name TEXT,
  priority TEXT DEFAULT 'medium' CHECK(priority IN ('high', 'medium', 'low', 'never_filter')),
  boost REAL DEFAULT 0.1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(platform, source_type, source_id)
);

-- Shell 6 Module 0: List members cache
CREATE TABLE IF NOT EXISTS list_members (
  list_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  member_handle TEXT NOT NULL,
  member_name TEXT,
  member_verified INTEGER DEFAULT 0,
  last_refreshed TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (list_id, member_handle)
);

-- Shell 6 indexes
CREATE INDEX IF NOT EXISTS idx_operator_feedback_post ON operator_feedback(post_id);
CREATE INDEX IF NOT EXISTS idx_feedback_embeddings_feedback ON feedback_embeddings(feedback);
CREATE INDEX IF NOT EXISTS idx_source_priorities_platform ON source_priorities(platform, source_type);
CREATE INDEX IF NOT EXISTS idx_list_members_list ON list_members(list_id, platform);
`;

// Shell 9: Cross-validation tables
const SHELL9_SCHEMA_DDL = `
-- Shell 9 Module 0: Cross-validation results (multi-model comparison)
CREATE TABLE IF NOT EXISTS cross_validation_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id),
  primary_model TEXT NOT NULL,
  primary_score REAL NOT NULL,
  validator_model TEXT NOT NULL,
  validator_score REAL NOT NULL,
  agreement BOOLEAN NOT NULL,
  disagreement_delta REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Shell 9 Module 0: Dissenting views (alternative interpretations)
CREATE TABLE IF NOT EXISTS dissenting_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id),
  has_alternative BOOLEAN NOT NULL,
  checks TEXT NOT NULL,
  applicable_count INTEGER NOT NULL,
  alternative_interpretation TEXT,
  confidence REAL,
  generated_by_model TEXT NOT NULL,
  trigger_reason TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CHECK(json_valid(checks))
);

-- Shell 9 indexes
CREATE INDEX IF NOT EXISTS idx_cross_validation_post ON cross_validation_results(post_id);
CREATE INDEX IF NOT EXISTS idx_dissenting_views_post ON dissenting_views(post_id);
`;

// Shell 10: Quarantine log table
const SHELL10_SCHEMA_DDL = `
-- Shell 10 Module 0: Quarantine log (transparent rejection tracking)
CREATE TABLE IF NOT EXISTS quarantine_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id TEXT NOT NULL REFERENCES posts(id),
  filter_level TEXT NOT NULL CHECK(filter_level IN ('L1', 'L2', 'L3')),
  rejection_reason TEXT NOT NULL,
  rejection_detail TEXT,
  l2_relevance REAL,
  l2_category TEXT,
  l3_relevance REAL,
  l3_summary TEXT,
  values_applied TEXT,
  rescued BOOLEAN DEFAULT 0,
  rescued_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Shell 10 indexes
CREATE INDEX IF NOT EXISTS idx_quarantine_created_level
  ON quarantine_log(created_at, filter_level);
CREATE INDEX IF NOT EXISTS idx_quarantine_rescued
  ON quarantine_log(rescued) WHERE rescued = 0;
CREATE INDEX IF NOT EXISTS idx_quarantine_reason
  ON quarantine_log(rejection_reason);
`;

// Shell 11: Outbound filter audit table
const SHELL11_SCHEMA_DDL = `
-- Shell 11 Module 0: Outbound filter audit log
CREATE TABLE IF NOT EXISTS outbound_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_type TEXT NOT NULL,
  original_content TEXT NOT NULL,
  filtered_content TEXT,
  pii_scrubbed TEXT,
  metadata_stripped TEXT,
  boundary_check_result TEXT NOT NULL,
  boundary_check_detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Shell 11 indexes
CREATE INDEX IF NOT EXISTS idx_outbound_audit_action ON outbound_audit(action_type);
CREATE INDEX IF NOT EXISTS idx_outbound_audit_created ON outbound_audit(created_at);
`;

// Shell 13: Comment Engagement tables
const SHELL13_SCHEMA_DDL = `
-- Shell 13: Comments scraped from posts
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  author_display_name TEXT NOT NULL DEFAULT '',
  author_verified INTEGER DEFAULT 0,
  text TEXT NOT NULL,
  likes INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  is_reply_to TEXT,
  depth INTEGER DEFAULT 0,
  scraped_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id);
CREATE INDEX IF NOT EXISTS idx_comments_created ON comments(created_at);

-- Shell 13: Outbound queue (proposed replies awaiting operator approval)
CREATE TABLE IF NOT EXISTS outbound_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL DEFAULT 'twitter',
  target_post_id TEXT NOT NULL,
  target_comment_id TEXT,
  proposed_text TEXT NOT NULL,
  final_text TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','sent','failed','discarded')),
  confidence REAL,
  viewpoint_topic TEXT,
  filter_report TEXT,
  operator_approved_at TEXT,
  sent_at TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_outbound_status ON outbound_queue(status);
CREATE INDEX IF NOT EXISTS idx_outbound_created ON outbound_queue(created_at);

-- Shell 13: Write audit log (immutable, append-only)
CREATE TABLE IF NOT EXISTS write_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  outbound_id INTEGER NOT NULL REFERENCES outbound_queue(id),
  action TEXT NOT NULL
    CHECK (action IN
      ('proposed','approved','edited','sent','failed','discarded','kill_switch')),
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Immutability triggers (same pattern as Shell 4 audit_log)
CREATE TRIGGER IF NOT EXISTS write_audit_log_no_delete
BEFORE DELETE ON write_audit_log
BEGIN
  SELECT RAISE(ABORT, 'write_audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS write_audit_log_no_update
BEFORE UPDATE ON write_audit_log
BEGIN
  SELECT RAISE(ABORT, 'write_audit_log is append-only');
END;
`;

// ── Shell 13 Row Types ────────────────────────────────────────

export interface CommentRow {
    id: string;
    post_id: string;
    author_handle: string;
    author_display_name: string;
    author_verified: number;
    text: string;
    likes: number;
    created_at: string;
    is_reply_to: string | null;
    depth: number;
    scraped_at: string;
}

export interface OutboundQueueRow {
    id: number;
    platform: string;
    target_post_id: string;
    target_comment_id: string | null;
    proposed_text: string;
    final_text: string | null;
    status: 'pending' | 'approved' | 'sent' | 'failed' | 'discarded';
    confidence: number | null;
    viewpoint_topic: string | null;
    filter_report: string | null;
    operator_approved_at: string | null;
    sent_at: string | null;
    error_message: string | null;
    created_at: string;
}

export interface WriteAuditLogRow {
    id: number;
    outbound_id: number;
    action: string;
    details: string | null;
    created_at: string;
}

// ── Shell 15 Schema: Mobile API Bridge ────────────────────────

const SHELL15_SCHEMA_DDL = `
-- Shell 15: Mobile devices paired via Variant-B challenge-response.
CREATE TABLE IF NOT EXISTS mobile_devices (
  id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT,
  expires_at TEXT,
  rotation_pending INTEGER NOT NULL DEFAULT 0,
  rotation_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_mobile_devices_active_prefix
  ON mobile_devices(token_prefix)
  WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mobile_devices_unique_active_name
  ON mobile_devices(device_name)
  WHERE revoked_at IS NULL;

-- Shell 15: monotonic feed counter for incremental sync (?since=<N>).
-- Single-row table guarded by CHECK (id = 1).
CREATE TABLE IF NOT EXISTS feed_version (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  counter INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO feed_version (id, counter) VALUES (1, 0);
`;

// ── Shell 17 Schema: Onboarding Wizard seed tracking ──────────

const SHELL17_SCHEMA_DDL = `
-- Shell 17: onboarding_seeds tracks rows added by the wizard so that
-- POST /onboarding/reset?wipe_seeds=true can delete them surgically
-- without touching anything added by hand afterwards.
--
-- key semantics by kind:
--   l1_muted_keyword         → the keyword string
--   l2_filter_out_category   → the category string
--   l3_interest_key          → the interests record key
--   source_priority          → source_priorities.id (as TEXT)
CREATE TABLE IF NOT EXISTS onboarding_seeds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN (
    'l1_muted_keyword',
    'l2_filter_out_category',
    'l3_interest_key',
    'source_priority'
  )),
  key TEXT NOT NULL,
  archetype_id TEXT NOT NULL,
  seeded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(kind, key)
);
CREATE INDEX IF NOT EXISTS idx_onboarding_seeds_archetype ON onboarding_seeds(archetype_id);
`;

export interface OnboardingSeedRow {
    id: number;
    kind: "l1_muted_keyword" | "l2_filter_out_category" | "l3_interest_key" | "source_priority";
    key: string;
    archetype_id: string;
    seeded_at: string;
}

export interface MobileDeviceRow {
    id: string;
    device_name: string;
    token_hash: string;
    token_prefix: string;
    scopes_json: string;
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
    expires_at: string | null;
    rotation_pending: number;
    rotation_code: string | null;
}

// ============================================================
// DATABASE MANAGER
// ============================================================

/**
 * Synchronous SQLite database manager for the OpenAlter pipeline.
 *
 * Core-only class. Guardian NEVER receives a DatabaseManager reference —
 * it receives an AuditLogger instance instead (TB-4).
 */
export class DatabaseManager {
    private db: Database.Database;
    private closed = false;

    // Cached prepared statements (created in initialize())
    private stmts!: {
        insertPost: Database.Statement;
        getPost: Database.Statement;
        postExists: Database.Statement;
        updatePostMedia: Database.Statement;
        deletePost: Database.Statement;
        insertFilterResult: Database.Statement;
        updateFilterResult: Database.Statement;
        getFilterResultsForCycle: Database.Statement;
        getShownPosts: Database.Statement;
        getRetryablePosts: Database.Statement;
        getFilterResult: Database.Statement;
        incrementFailureCount: Database.Statement;
        insertEmbedding: Database.Statement;
        getRecentEmbeddings: Database.Statement;
        insertCycleMetrics: Database.Statement;
        getRecentCycleMetrics: Database.Statement;
        insertAuditLog: Database.Statement;
        countPosts: Database.Statement;
        countFilterResults: Database.Statement;
        countEmbeddings: Database.Statement;
        countAuditLog: Database.Statement;
        countCycleMetrics: Database.Statement;
    };

    constructor(private readonly dbPath: string) {
        // Create parent directory if it doesn't exist
        mkdirSync(dirname(dbPath), { recursive: true });
        this.db = new Database(dbPath);
    }

    /**
     * Initialize database: set PRAGMAs (WAL FIRST), create tables + indexes,
     * prepare cached statements.
     */
    initialize(): void {
        this.ensureOpen();

        // PRAGMAs — ORDER MATTERS: WAL must be first
        this.db.pragma("journal_mode = WAL");
        this.db.pragma("foreign_keys = ON");
        this.db.pragma("busy_timeout = 5000");

        // Create tables and indexes
        this.db.exec(SCHEMA_DDL);

        // Shell 3 tables (AFTER Shell 2 tables — feedback has FK on posts)
        this.db.exec(SHELL3_SCHEMA_DDL);

        // Shell 3 posts column extensions (safe — idempotent)
        this.addColumnIfNotExists('posts', 'quarantine_reason', 'TEXT');
        this.addColumnIfNotExists('posts', 'rescued_at', 'TEXT');

        // Shell 4: Audit trail immutability triggers + composite indexes
        this.db.exec(SHELL4_SCHEMA_DDL);

        // Shell 6: RAG feedback system tables + social graph
        this.db.exec(SHELL6_SCHEMA_DDL);

        // Shell 9: Cross-validation tables
        this.db.exec(SHELL9_SCHEMA_DDL);

        // Shell 10: Quarantine log table
        this.db.exec(SHELL10_SCHEMA_DDL);

        // Shell 11: Outbound filter audit table
        this.db.exec(SHELL11_SCHEMA_DDL);

        // Shell 13: Comment Engagement tables + write_audit_log immutability
        this.db.exec(SHELL13_SCHEMA_DDL);

        // Shell 15: Mobile devices + feed_version counter
        this.db.exec(SHELL15_SCHEMA_DDL);

        // Shell 17: Onboarding wizard seed tracking
        this.db.exec(SHELL17_SCHEMA_DDL);

        // Shell 9: ALTER TABLE filter_results — 4 new columns (idempotent)
        this.addColumnIfNotExists('filter_results', 'cross_validated', 'BOOLEAN DEFAULT 0');
        this.addColumnIfNotExists('filter_results', 'validator_score', 'REAL');
        this.addColumnIfNotExists('filter_results', 'disagreement_flag', 'BOOLEAN DEFAULT 0');
        this.addColumnIfNotExists('filter_results', 'dissenting_view_id', 'INTEGER REFERENCES dissenting_views(id)');

        // Shell 15: filter_results.shown_at_version — pinned feed_version at the shown transition
        this.addColumnIfNotExists('filter_results', 'shown_at_version', 'INTEGER');
        this.db.exec(
            `CREATE INDEX IF NOT EXISTS idx_filter_results_shown_version
               ON filter_results(shown_at_version)
               WHERE final_status = 'shown'`,
        );

        // Prepare cached statements
        this.stmts = {
            // INSERT OR IGNORE — duplicate post ID = silent skip (Module 8 step 3)
            insertPost: this.db.prepare(`
                INSERT OR IGNORE INTO posts
                (id, platform, author_handle, author_display_name, content_text, content_lang,
                 media_json, metrics_likes, metrics_reposts, metrics_replies, raw_url, created_at, scraped_at)
                VALUES (@id, @platform, @author_handle, @author_display_name, @content_text, @content_lang,
                        @media_json, @metrics_likes, @metrics_reposts, @metrics_replies, @raw_url, @created_at, @scraped_at)
            `),
            getPost: this.db.prepare(`SELECT * FROM posts WHERE id = ?`),
            postExists: this.db.prepare(`SELECT 1 FROM posts WHERE id = ?`),
            updatePostMedia: this.db.prepare(`UPDATE posts SET media_json = ? WHERE id = ?`),
            deletePost: this.db.prepare(`DELETE FROM posts WHERE id = ?`),

            // INSERT OR IGNORE — filter_results.post_id is PK, so re-scraped
            // posts (which reach the orchestrator because scraper has no dedup)
            // preserve their original cycle's verdict instead of PK-crashing.
            insertFilterResult: this.db.prepare(`
                INSERT OR IGNORE INTO filter_results
                (post_id, cycle_id, l1_passed, l1_reason, l2_category, l2_sentiment, l2_confidence,
                 l3_relevance, l3_summary, l3_reason, final_status, failure_count)
                VALUES (@post_id, @cycle_id, @l1_passed, @l1_reason, @l2_category, @l2_sentiment, @l2_confidence,
                        @l3_relevance, @l3_summary, @l3_reason, @final_status, @failure_count)
            `),
            updateFilterResult: this.db.prepare(`
                UPDATE filter_results SET
                    l1_passed = COALESCE(@l1_passed, l1_passed),
                    l1_reason = COALESCE(@l1_reason, l1_reason),
                    l2_category = COALESCE(@l2_category, l2_category),
                    l2_sentiment = COALESCE(@l2_sentiment, l2_sentiment),
                    l2_confidence = COALESCE(@l2_confidence, l2_confidence),
                    l3_relevance = COALESCE(@l3_relevance, l3_relevance),
                    l3_summary = COALESCE(@l3_summary, l3_summary),
                    l3_reason = COALESCE(@l3_reason, l3_reason),
                    final_status = COALESCE(@final_status, final_status),
                    failure_count = COALESCE(@failure_count, failure_count)
                WHERE post_id = @post_id
            `),
            getFilterResultsForCycle: this.db.prepare(
                `SELECT * FROM filter_results WHERE cycle_id = ?`,
            ),
            getShownPosts: this.db.prepare(`
                SELECT p.*, fr.cycle_id, fr.l1_passed, fr.l1_reason, fr.l2_category,
                       fr.l2_sentiment, fr.l2_confidence, fr.l3_relevance, fr.l3_summary,
                       fr.l3_reason, fr.final_status, fr.failure_count, fr.processed_at
                FROM posts p
                JOIN filter_results fr ON p.id = fr.post_id
                WHERE fr.final_status = 'shown'
                ORDER BY fr.processed_at DESC
                LIMIT ? OFFSET ?
            `),
            getRetryablePosts: this.db.prepare(`
                SELECT p.*, fr.cycle_id, fr.l1_passed, fr.l1_reason, fr.l2_category,
                       fr.l2_sentiment, fr.l2_confidence, fr.l3_relevance, fr.l3_summary,
                       fr.l3_reason, fr.final_status, fr.failure_count, fr.processed_at
                FROM posts p
                JOIN filter_results fr ON p.id = fr.post_id
                WHERE fr.final_status = 'unprocessed'
                  AND fr.failure_count < ?
                  AND fr.l1_passed = 1
                ORDER BY fr.processed_at ASC
            `),
            getFilterResult: this.db.prepare(
                `SELECT * FROM filter_results WHERE post_id = ?`,
            ),
            incrementFailureCount: this.db.prepare(
                `UPDATE filter_results SET failure_count = failure_count + 1 WHERE post_id = ?`,
            ),

            insertEmbedding: this.db.prepare(`
                INSERT INTO embeddings (post_id, vector, model)
                VALUES (?, ?, ?)
            `),
            getRecentEmbeddings: this.db.prepare(`
                SELECT post_id, vector FROM embeddings
                WHERE created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ? || ' days')
            `),

            insertCycleMetrics: this.db.prepare(`
                INSERT INTO cycle_metrics
                (cycle_id, total_scraped, passed_l1, passed_l2, passed_l3, final_shown,
                 unprocessed_count, failed_permanently_count, retry_count, validation_failure_count,
                 l2_avg_confidence, l3_avg_relevance, processing_time_ms)
                VALUES (@cycle_id, @total_scraped, @passed_l1, @passed_l2, @passed_l3, @final_shown,
                        @unprocessed_count, @failed_permanently_count, @retry_count, @validation_failure_count,
                        @l2_avg_confidence, @l3_avg_relevance, @processing_time_ms)
            `),
            getRecentCycleMetrics: this.db.prepare(
                `SELECT * FROM cycle_metrics ORDER BY created_at DESC LIMIT ?`,
            ),

            insertAuditLog: this.db.prepare(`
                INSERT INTO audit_log (actor, action, target, metadata)
                VALUES (@actor, @action, @target, @metadata)
            `),

            countPosts: this.db.prepare(`SELECT COUNT(*) AS count FROM posts`),
            countFilterResults: this.db.prepare(`SELECT COUNT(*) AS count FROM filter_results`),
            countEmbeddings: this.db.prepare(`SELECT COUNT(*) AS count FROM embeddings`),
            countAuditLog: this.db.prepare(`SELECT COUNT(*) AS count FROM audit_log`),
            countCycleMetrics: this.db.prepare(`SELECT COUNT(*) AS count FROM cycle_metrics`),
        };
    }

    /** Close the database connection. */
    close(): void {
        this.db.close();
        this.closed = true;
    }

    // ── Posts ──────────────────────────────────────────────────

    /**
     * Insert a NormalizedPost into the database.
     * Uses INSERT OR IGNORE — duplicate post ID = silent skip.
     */
    insertPost(post: NormalizedPost): void {
        this.ensureOpen();
        this.stmts.insertPost.run({
            id: post.id,
            platform: post.platform,
            author_handle: post.author.handle,
            author_display_name: post.author.displayName,
            content_text: post.content.text,
            content_lang: post.content.lang ?? null,
            media_json: post.media ? JSON.stringify(post.media) : null,
            metrics_likes: post.metrics?.likes ?? null,
            metrics_reposts: post.metrics?.reposts ?? null,
            metrics_replies: post.metrics?.replies ?? null,
            raw_url: post.raw_url,
            created_at: post.timestamps.created,
            scraped_at: post.timestamps.scraped,
        });
    }

    /**
     * Replace the `media_json` column for a post.
     * @returns number of rows updated. 0 = post no longer exists (deleted mid-flight).
     */
    updatePostMedia(id: string, media: NormalizedMedia[]): number {
        this.ensureOpen();
        const payload = media.length > 0 ? JSON.stringify(media) : null;
        const info = this.stmts.updatePostMedia.run(payload, id);
        return info.changes;
    }

    /**
     * Delete a post row and all child rows. Optionally also removes the per-post
     * media directory under `mediaStorageDir`.
     *
     * FS cleanup is best-effort: logged via AuditLogger if a logger is provided,
     * otherwise silent. A startup sweep of the storage dir can catch orphans.
     */
    deletePost(id: string, opts?: { mediaStorageDir?: string }): void {
        this.ensureOpen();
        const tx = this.db.transaction((pid: string) => {
            this.db.prepare(`DELETE FROM operator_feedback WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM feedback_embeddings WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM cross_validation_results WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM dissenting_views WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM quarantine_log WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM embeddings WHERE post_id = ?`).run(pid);
            this.db.prepare(`DELETE FROM filter_results WHERE post_id = ?`).run(pid);
            this.stmts.deletePost.run(pid);
        });
        tx(id);

        if (opts?.mediaStorageDir) {
            const dir = opts.mediaStorageDir;
            // Best-effort async cleanup — don't block the DB caller, don't throw.
            void import("node:fs/promises").then(({ rm }) =>
                rm(`${dir.replace(/\/$/, "")}/${id}`, { recursive: true, force: true }).catch(() => { /* ignore */ })
            );
        }
    }

    /** Get a stored post by ID, or null if not found. */
    getPost(id: string): StoredPost | null {
        this.ensureOpen();
        return (this.stmts.getPost.get(id) as StoredPost | undefined) ?? null;
    }

    /** Check if a post exists in the database. */
    postExists(id: string): boolean {
        this.ensureOpen();
        return this.stmts.postExists.get(id) !== undefined;
    }

    // ── Filter Results ────────────────────────────────────────

    /** Insert a filter result. FK enforced — post must exist. */
    /** @returns true if a new row was inserted, false if the post already had one. */
    insertFilterResult(result: FilterResult): boolean {
        this.ensureOpen();
        const info = this.stmts.insertFilterResult.run({
            ...result,
            failure_count: result.failure_count ?? 0,
        });
        return info.changes > 0;
    }

    /** Partial update of a filter result. */
    updateFilterResult(
        postId: string,
        updates: Partial<Omit<FilterResult, "post_id">>,
    ): void {
        this.ensureOpen();
        this.stmts.updateFilterResult.run({
            post_id: postId,
            l1_passed: updates.l1_passed ?? null,
            l1_reason: updates.l1_reason ?? null,
            l2_category: updates.l2_category ?? null,
            l2_sentiment: updates.l2_sentiment ?? null,
            l2_confidence: updates.l2_confidence ?? null,
            l3_relevance: updates.l3_relevance ?? null,
            l3_summary: updates.l3_summary ?? null,
            l3_reason: updates.l3_reason ?? null,
            final_status: updates.final_status ?? null,
            failure_count: updates.failure_count ?? null,
        });
    }

    /** Get all filter results for a specific cycle. */
    getFilterResultsForCycle(cycleId: string): FilterResult[] {
        this.ensureOpen();
        return this.stmts.getFilterResultsForCycle.all(cycleId) as FilterResult[];
    }

    /** Get posts with final_status='shown', paginated. */
    getShownPosts(limit: number, offset: number): PostWithResult[] {
        this.ensureOpen();
        return this.stmts.getShownPosts.all(limit, offset) as PostWithResult[];
    }

    /**
     * Get posts eligible for retry: final_status='unprocessed' AND failure_count < maxFailures.
     */
    getRetryablePosts(maxFailures: number): PostWithResult[] {
        this.ensureOpen();
        return this.stmts.getRetryablePosts.all(maxFailures) as PostWithResult[];
    }

    /** Get a single filter result by post ID. Returns null if not found. */
    getFilterResult(postId: string): FilterResult | null {
        this.ensureOpen();
        return (this.stmts.getFilterResult.get(postId) as FilterResult | undefined) ?? null;
    }

    /** Increment failure_count by 1 for poison pill tracking. */
    incrementFailureCount(postId: string): void {
        this.ensureOpen();
        this.stmts.incrementFailureCount.run(postId);
    }

    // ── Embeddings ────────────────────────────────────────────

    /**
     * Insert an embedding vector for a post.
     * Float32Array → Buffer (BLOB). LE byte order assumed.
     * "LE byte order. All modern platforms (x86, ARM, Apple Silicon) are LE.
     *  If porting to BE architecture, vector bytes must be swapped."
     */
    insertEmbedding(
        postId: string,
        vector: Float32Array,
        model: string,
    ): void {
        this.ensureOpen();
        const buffer = Buffer.from(
            vector.buffer,
            vector.byteOffset,
            vector.byteLength,
        );
        this.stmts.insertEmbedding.run(postId, buffer, model);
    }

    /**
     * Get recent embeddings within windowDays.
     * BLOB → Float32Array conversion.
     */
    getRecentEmbeddings(
        windowDays: number,
    ): Array<{ postId: string; vector: Float32Array }> {
        this.ensureOpen();
        const rows = this.stmts.getRecentEmbeddings.all(windowDays) as Array<{
            post_id: string;
            vector: Buffer;
        }>;
        return rows.map((row) => ({
            postId: row.post_id,
            vector: new Float32Array(
                row.vector.buffer,
                row.vector.byteOffset,
                row.vector.byteLength / Float32Array.BYTES_PER_ELEMENT,
            ),
        }));
    }

    // ── Cycle Metrics ─────────────────────────────────────────

    /** Insert pipeline cycle metrics. */
    insertCycleMetrics(metrics: CycleMetrics): void {
        this.ensureOpen();
        this.stmts.insertCycleMetrics.run(metrics);
    }

    /** Get the N most recent cycle metrics (descending by created_at). */
    getRecentCycleMetrics(count: number): CycleMetrics[] {
        this.ensureOpen();
        return this.stmts.getRecentCycleMetrics.all(count) as CycleMetrics[];
    }

    // ── Audit Log (append-only — SI-10) ───────────────────────

    /**
     * Insert an audit log entry. Append-only by design.
     * NO updateAuditLog, NO deleteAuditLog methods exist.
     */
    insertAuditLog(entry: AuditLogEntry): void {
        this.ensureOpen();
        this.stmts.insertAuditLog.run({
            actor: entry.actor,
            action: entry.action,
            target: entry.target ?? null,
            metadata: entry.metadata ?? null,
        });
    }

    // ── Maintenance ───────────────────────────────────────────

    /**
     * Run VACUUM on the database.
     * WARNING: Locks the entire DB — do NOT call during pipeline execution.
     */
    vacuum(): void {
        this.ensureOpen();
        this.db.exec("VACUUM");
    }

    /** Get row counts for all tables and database file size. */
    getStats(): DatabaseStats {
        this.ensureOpen();
        let dbSizeBytes = 0;
        try {
            dbSizeBytes = statSync(this.dbPath).size;
        } catch {
            // DB might be in-memory (:memory:)
        }

        return {
            posts: (this.stmts.countPosts.get() as { count: number }).count,
            filter_results: (this.stmts.countFilterResults.get() as { count: number }).count,
            embeddings: (this.stmts.countEmbeddings.get() as { count: number }).count,
            audit_log: (this.stmts.countAuditLog.get() as { count: number }).count,
            cycle_metrics: (this.stmts.countCycleMetrics.get() as { count: number }).count,
            db_size_bytes: dbSizeBytes,
        };
    }

    /** Get the underlying better-sqlite3 Database instance (for testing only). */
    getRawDatabase(): Database.Database {
        return this.db;
    }

    // ── Shell 3: Feedback ─────────────────────────────────────

    /** Insert feedback for a post. Throws on duplicate post_id (UNIQUE constraint). */
    insertFeedback(postId: string, action: 'approve' | 'reject' | 'rescue', note?: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            'INSERT INTO feedback (post_id, action, note) VALUES (?, ?, ?)'
        );
        stmt.run(postId, action, note ?? null);
    }

    /** Get feedback for a post. Returns null if not found. */
    getFeedback(postId: string): { action: string; note: string | null; created_at: string } | null {
        this.ensureOpen();
        const stmt = this.db.prepare('SELECT action, note, created_at FROM feedback WHERE post_id = ?');
        return (stmt.get(postId) as { action: string; note: string | null; created_at: string } | undefined) ?? null;
    }

    /** Update feedback for a post. Throws if post_id not found. */
    updateFeedback(postId: string, action: 'approve' | 'reject' | 'rescue', note?: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "UPDATE feedback SET action = ?, note = ?, created_at = datetime('now') WHERE post_id = ?"
        );
        const result = stmt.run(action, note ?? null, postId);
        if (result.changes === 0) {
            throw new Error(`No feedback found for post_id: ${postId}`);
        }
    }

    // ── Shell 3: Scheduler State ──────────────────────────────

    /** Get a scheduler state value by key. Returns null if not found. */
    getSchedulerState(key: string): string | null {
        this.ensureOpen();
        const stmt = this.db.prepare('SELECT value FROM scheduler_state WHERE key = ?');
        const row = stmt.get(key) as { value: string } | undefined;
        return row?.value ?? null;
    }

    /** Set a scheduler state value (upsert). */
    setSchedulerState(key: string, value: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "INSERT INTO scheduler_state (key, value, updated_at) VALUES (?, ?, datetime('now')) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
        );
        stmt.run(key, value);
    }

    // ── Shell 3: Quarantine ───────────────────────────────────

    /** Set rescued_at timestamp on a post. Throws if post not found. */
    rescuePost(postId: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare("UPDATE posts SET rescued_at = datetime('now') WHERE id = ?");
        const result = stmt.run(postId);
        if (result.changes === 0) {
            throw new Error(`Post not found: ${postId}`);
        }
    }

    // ── Shell 3: API Query Methods ────────────────────────────

    /** Get paginated feed posts (final_status='shown'), with optional feedback join. */
    getFeedPosts(options: { page: number; limit: number; sort: "relevance" | "time" }): Array<Record<string, unknown>> {
        this.ensureOpen();
        const offset = (options.page - 1) * options.limit;
        const orderBy = options.sort === "relevance"
            ? "fr.l3_relevance DESC"
            : "p.created_at DESC";
        const stmt = this.db.prepare(`
            SELECT p.id, p.platform, p.author_handle, p.author_display_name,
                   SUBSTR(p.content_text, 1, 500) AS content_text,
                   p.content_lang, p.media_json, p.raw_url, p.created_at, p.scraped_at,
                   fr.l2_category, fr.l2_confidence, fr.l3_relevance, fr.l3_summary,
                   fr.final_status, fr.disagreement_flag, fr.dissenting_view_id,
                   f.action AS feedback_action, f.note AS feedback_note
            FROM posts p
            JOIN filter_results fr ON p.id = fr.post_id
            LEFT JOIN feedback f ON p.id = f.post_id
            WHERE fr.final_status = 'shown'
            ORDER BY ${orderBy}
            LIMIT ? OFFSET ?
        `);
        return stmt.all(options.limit, offset) as Array<Record<string, unknown>>;
    }

    /** Count total feed posts (final_status='shown'). */
    getFeedPostCount(): number {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM posts p
            JOIN filter_results fr ON p.id = fr.post_id
            WHERE fr.final_status = 'shown'
        `);
        return (stmt.get() as { count: number }).count;
    }

    /** Get full post detail by ID (with filter_results + feedback). Returns null if not found. */
    getPostDetail(postId: string): Record<string, unknown> | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT p.*, fr.l1_passed, fr.l1_reason, fr.l2_category, fr.l2_sentiment,
                   fr.l2_confidence, fr.l3_relevance, fr.l3_summary, fr.l3_reason,
                   fr.final_status, fr.failure_count, fr.processed_at,
                   fr.cross_validated, fr.validator_score,
                   fr.disagreement_flag, fr.dissenting_view_id,
                   f.action AS feedback_action, f.note AS feedback_note
            FROM posts p
            LEFT JOIN filter_results fr ON p.id = fr.post_id
            LEFT JOIN feedback f ON p.id = f.post_id
            WHERE p.id = ?
        `);
        return (stmt.get(postId) as Record<string, unknown> | undefined) ?? null;
    }

    /** Get paginated quarantine posts. tab='review' = filtered_l2/l3, tab='technical' = filtered_l1/failed. */
    getQuarantinePosts(options: { page: number; limit: number; tab: "review" | "technical" }): Array<Record<string, unknown>> {
        this.ensureOpen();
        const offset = (options.page - 1) * options.limit;
        const statusFilter = options.tab === "review"
            ? "fr.final_status IN ('filtered_l2', 'filtered_l3')"
            : "fr.final_status IN ('filtered_l1', 'failed_permanently')";
        const stmt = this.db.prepare(`
            SELECT p.id, p.platform, p.author_handle, p.author_display_name,
                   SUBSTR(p.content_text, 1, 500) AS content_text,
                   p.content_lang, p.raw_url, p.created_at, p.scraped_at,
                   p.quarantine_reason, p.rescued_at,
                   fr.l1_reason, fr.l2_category, fr.l2_confidence,
                   fr.l3_relevance, fr.l3_summary, fr.final_status,
                   f.action AS feedback_action, f.note AS feedback_note
            FROM posts p
            JOIN filter_results fr ON p.id = fr.post_id
            LEFT JOIN feedback f ON p.id = f.post_id
            WHERE ${statusFilter}
            ORDER BY fr.processed_at DESC
            LIMIT ? OFFSET ?
        `);
        return stmt.all(options.limit, offset) as Array<Record<string, unknown>>;
    }

    /** Count quarantine posts for a tab. */
    getQuarantineCount(tab: "review" | "technical"): number {
        this.ensureOpen();
        const statusFilter = tab === "review"
            ? "fr.final_status IN ('filtered_l2', 'filtered_l3')"
            : "fr.final_status IN ('filtered_l1', 'failed_permanently')";
        const stmt = this.db.prepare(`
            SELECT COUNT(*) AS count
            FROM posts p
            JOIN filter_results fr ON p.id = fr.post_id
            WHERE ${statusFilter}
        `);
        return (stmt.get() as { count: number }).count;
    }

    // ── Shell 3: System + Audit Query Methods ────────────────

    /** Get recent cycle history from cycle_metrics. */
    getCycleHistory(limit: number): Array<Record<string, unknown>> {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT * FROM cycle_metrics ORDER BY created_at DESC LIMIT ?
        `);
        const rows = stmt.all(limit) as Array<Record<string, unknown>>;
        return rows.map((row) => ({
            cycleId: row.cycle_id,
            totalScraped: row.total_scraped,
            passedL1: row.passed_l1,
            passedL2: row.passed_l2,
            passedL3: row.passed_l3,
            finalShown: row.final_shown,
            l2AvgConfidence: row.l2_avg_confidence,
            l3AvgRelevance: row.l3_avg_relevance,
            processingTimeMs: row.processing_time_ms,
            createdAt: row.created_at,
        }));
    }

    /**
     * Build WHERE clause + args from audit log filter options.
     * All filtering uses parameterized queries (never string interpolation).
     */
    private buildAuditWhere(options: {
        actor?: string;
        actions?: string[];
        after?: string;
        before?: string;
    }): { where: string; args: unknown[] } {
        const conditions: string[] = [];
        const args: unknown[] = [];

        if (options.actor) {
            conditions.push("actor = ?");
            args.push(options.actor);
        }
        if (options.actions && options.actions.length > 0) {
            conditions.push(`action IN (${options.actions.map(() => "?").join(",")})`);
            args.push(...options.actions);
        }
        if (options.after) {
            conditions.push("created_at > ?");
            args.push(options.after);
        }
        if (options.before) {
            conditions.push("created_at < ?");
            args.push(options.before);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
        return { where, args };
    }

    /** Get paginated audit log entries with full filtering. Parses metadata JSON. */
    getAuditLog(options: {
        actor?: string;
        actions?: string[];
        after?: string;
        before?: string;
        limit: number;
        offset: number;
    }): Array<Record<string, unknown>> {
        this.ensureOpen();
        const { where, args } = this.buildAuditWhere(options);

        const rows = this.db.prepare(
            `SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
        ).all(...args, options.limit, options.offset) as Array<Record<string, unknown>>;

        return rows.map((row) => ({
            id: row.id,
            actor: row.actor,
            action: row.action,
            target: row.target ?? null,
            metadata: this.safeJsonParse(row.metadata as string | null),
            createdAt: row.created_at,
        }));
    }

    /** Count audit log entries with full filtering. */
    getAuditLogCount(options: {
        actor?: string;
        actions?: string[];
        after?: string;
        before?: string;
    }): number {
        this.ensureOpen();
        const { where, args } = this.buildAuditWhere(options);

        const stmt = this.db.prepare(`SELECT COUNT(*) AS count FROM audit_log ${where}`);
        return (stmt.get(...args) as { count: number }).count;
    }

    /** Get system stats: counts of posts, feedback, cycle_metrics. */
    getSystemStats(): { postCount: number; feedbackCount: number; cycleCount: number } {
        this.ensureOpen();
        const postCount = (this.db.prepare("SELECT COUNT(*) AS c FROM posts").get() as { c: number }).c;
        const feedbackCount = (this.db.prepare("SELECT COUNT(*) AS c FROM feedback").get() as { c: number }).c;
        const cycleCount = (this.db.prepare("SELECT COUNT(*) AS c FROM cycle_metrics").get() as { c: number }).c;
        return { postCount, feedbackCount, cycleCount };
    }

    // ── Shell 6: Operator Feedback (RAG learning) ─────────────

    /**
     * Upsert operator feedback for a post.
     * INSERT OR REPLACE — operator can change feedback.
     * Auto-enriches with L3 relevance and L2 category from filter_results.
     */
    upsertOperatorFeedback(
        postId: string,
        feedback: 'positive' | 'negative',
    ): { enriched: { l3_relevance: number | null; l2_category: string | null } } {
        this.ensureOpen();

        // Auto-enrich from filter_results
        const fr = this.db.prepare(
            'SELECT l3_relevance, l2_category FROM filter_results WHERE post_id = ?'
        ).get(postId) as { l3_relevance: number | null; l2_category: string | null } | undefined;

        const l3Relevance = fr?.l3_relevance ?? null;
        const l2Category = fr?.l2_category ?? null;

        this.db.prepare(`
            INSERT INTO operator_feedback (post_id, feedback, l3_relevance_at_feedback, l2_category_at_feedback)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(post_id) DO UPDATE SET
                feedback = excluded.feedback,
                l3_relevance_at_feedback = excluded.l3_relevance_at_feedback,
                l2_category_at_feedback = excluded.l2_category_at_feedback,
                created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        `).run(postId, feedback, l3Relevance, l2Category);

        return { enriched: { l3_relevance: l3Relevance, l2_category: l2Category } };
    }

    /** Get operator feedback for a specific post. Returns null if not found. */
    getOperatorFeedbackForPost(postId: string): {
        feedback: string;
        l3_relevance_at_feedback: number | null;
        l2_category_at_feedback: string | null;
        created_at: string;
    } | null {
        this.ensureOpen();
        const row = this.db.prepare(
            'SELECT feedback, l3_relevance_at_feedback, l2_category_at_feedback, created_at FROM operator_feedback WHERE post_id = ?'
        ).get(postId) as {
            feedback: string;
            l3_relevance_at_feedback: number | null;
            l2_category_at_feedback: string | null;
            created_at: string;
        } | undefined;
        return row ?? null;
    }

    /** Get aggregated operator feedback stats. */
    getOperatorFeedbackStats(): {
        total: number;
        positive: number;
        negative: number;
        profile_confidence: number;
        recent_7d: { positive: number; negative: number };
        feedback_rate: number;
    } {
        this.ensureOpen();

        const total = (this.db.prepare('SELECT COUNT(*) AS c FROM operator_feedback').get() as { c: number }).c;
        const positive = (this.db.prepare("SELECT COUNT(*) AS c FROM operator_feedback WHERE feedback = 'positive'").get() as { c: number }).c;
        const negative = (this.db.prepare("SELECT COUNT(*) AS c FROM operator_feedback WHERE feedback = 'negative'").get() as { c: number }).c;

        // Recent 7 days
        const recent7dPos = (this.db.prepare(
            "SELECT COUNT(*) AS c FROM operator_feedback WHERE feedback = 'positive' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')"
        ).get() as { c: number }).c;
        const recent7dNeg = (this.db.prepare(
            "SELECT COUNT(*) AS c FROM operator_feedback WHERE feedback = 'negative' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')"
        ).get() as { c: number }).c;

        // Profile confidence from interest_profile (if exists)
        const profile = this.db.prepare('SELECT confidence FROM interest_profile WHERE id = 1').get() as { confidence: number } | undefined;
        const profileConfidence = profile?.confidence ?? 0.0;

        // Feedback rate: total feedback / total shown posts
        const shownCount = (this.db.prepare("SELECT COUNT(*) AS c FROM filter_results WHERE final_status = 'shown'").get() as { c: number }).c;
        const feedbackRate = shownCount > 0 ? total / shownCount : 0;

        return {
            total,
            positive,
            negative,
            profile_confidence: profileConfidence,
            recent_7d: { positive: recent7dPos, negative: recent7dNeg },
            feedback_rate: Math.round(feedbackRate * 1000) / 1000,
        };
    }

    /**
     * Copy embedding from embeddings table to feedback_embeddings.
     * Returns true if embedding was found and copied, false otherwise.
     */
    copyEmbeddingToFeedback(postId: string, feedback: 'positive' | 'negative'): boolean {
        this.ensureOpen();

        const row = this.db.prepare(
            'SELECT vector FROM embeddings WHERE post_id = ?'
        ).get(postId) as { vector: Buffer } | undefined;

        if (!row) return false;

        this.db.prepare(`
            INSERT INTO feedback_embeddings (post_id, feedback, vector)
            VALUES (?, ?, ?)
            ON CONFLICT(post_id) DO UPDATE SET
                feedback = excluded.feedback,
                vector = excluded.vector,
                created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        `).run(postId, feedback, row.vector);

        return true;
    }

    /** Safely parse JSON string, returning null on failure. */
    private safeJsonParse(value: string | null): Record<string, unknown> | null {
        if (!value) return null;
        try {
            return JSON.parse(value) as Record<string, unknown>;
        } catch {
            return null;
        }
    }

    private ensureOpen(): void {
        if (this.closed) {
            throw new Error("DatabaseManager: database is closed");
        }
    }

    /** Safely add a column to a table if it doesn't already exist. */
    private addColumnIfNotExists(table: string, column: string, type: string): void {
        const columns = this.db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!columns.some(c => c.name === column)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        }
    }

    // ── Shell 9: Cross-Validation + Dissenting View ──────────

    /** Insert a cross-validation result. */
    insertCrossValidationResult(data: {
        post_id: string;
        primary_model: string;
        primary_score: number;
        validator_model: string;
        validator_score: number;
        agreement: boolean;
        disagreement_delta: number | null;
    }): void {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT OR REPLACE INTO cross_validation_results
            (post_id, primary_model, primary_score, validator_model,
             validator_score, agreement, disagreement_delta)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            data.post_id, data.primary_model, data.primary_score,
            data.validator_model, data.validator_score,
            data.agreement ? 1 : 0, data.disagreement_delta,
        );
    }

    /** Insert a dissenting view. Returns the row id. */
    insertDissentingView(data: {
        post_id: string;
        has_alternative: boolean;
        checks: string;
        applicable_count: number;
        alternative_interpretation: string | null;
        confidence: number | null;
        generated_by_model: string;
        trigger_reason: string;
    }): number {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT INTO dissenting_views
            (post_id, has_alternative, checks, applicable_count,
             alternative_interpretation, confidence, generated_by_model, trigger_reason)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(
            data.post_id,
            data.has_alternative ? 1 : 0,
            data.checks, data.applicable_count,
            data.alternative_interpretation, data.confidence,
            data.generated_by_model, data.trigger_reason,
        );
        return Number(result.lastInsertRowid);
    }

    /** Get cross-validation result for a post. */
    getCrossValidationForPost(postId: string): Record<string, unknown> | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT * FROM cross_validation_results WHERE post_id = ? LIMIT 1
        `);
        return (stmt.get(postId) as Record<string, unknown> | undefined) ?? null;
    }

    /** Get dissenting view for a post. */
    getDissentingViewForPost(postId: string): Record<string, unknown> | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT * FROM dissenting_views WHERE post_id = ? ORDER BY id DESC LIMIT 1
        `);
        return (stmt.get(postId) as Record<string, unknown> | undefined) ?? null;
    }

    // ── Shell 10: Quarantine Log ──────────────────────────────

    /** Insert a quarantine log entry when a post is rejected. */
    insertQuarantine(
        postId: string,
        filterLevel: 'L1' | 'L2' | 'L3',
        reason: string,
        detail?: string,
        extra?: {
            l2_relevance?: number;
            l2_category?: string;
            l3_relevance?: number;
            l3_summary?: string;
            values_applied?: string;
        },
    ): void {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT INTO quarantine_log
            (post_id, filter_level, rejection_reason, rejection_detail,
             l2_relevance, l2_category, l3_relevance, l3_summary, values_applied)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            postId,
            filterLevel,
            reason,
            detail ?? null,
            extra?.l2_relevance ?? null,
            extra?.l2_category ?? null,
            extra?.l3_relevance ?? null,
            extra?.l3_summary ?? null,
            extra?.values_applied ?? null,
        );
    }

    /**
     * Get paginated quarantine list with tab filtering.
     * Tab logic:
     *   review = L2 + L3 + L1 keyword_block
     *   technical = L1 dedup + L1 age_filter + L1 language
     *   all = no tab filter
     */
    getQuarantineList(params: {
        tab: 'review' | 'technical' | 'all';
        filter_level?: string;
        reason?: string;
        rescued?: boolean;
        page: number;
        per_page: number;
        sort: 'newest' | 'oldest' | 'relevance_desc';
        date_from?: string;
        date_to?: string;
    }): { items: Array<Record<string, unknown>>; total: number } {
        this.ensureOpen();

        const conditions: string[] = [];
        const args: unknown[] = [];

        // Tab filtering
        if (params.tab === 'review') {
            conditions.push(
                "(q.filter_level IN ('L2','L3') OR (q.filter_level='L1' AND q.rejection_reason IN ('blocklist_keyword','keyword_block')))",
            );
        } else if (params.tab === 'technical') {
            conditions.push(
                "(q.filter_level='L1' AND q.rejection_reason NOT IN ('blocklist_keyword','keyword_block'))",
            );
        }

        // Additional filters
        if (params.filter_level) {
            conditions.push('q.filter_level = ?');
            args.push(params.filter_level);
        }
        if (params.reason) {
            conditions.push('q.rejection_reason = ?');
            args.push(params.reason);
        }
        if (params.rescued !== undefined) {
            conditions.push('q.rescued = ?');
            args.push(params.rescued ? 1 : 0);
        }
        if (params.date_from) {
            conditions.push('q.created_at >= ?');
            args.push(params.date_from);
        }
        if (params.date_to) {
            conditions.push('q.created_at <= ?');
            args.push(params.date_to);
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const orderBy = params.sort === 'oldest'
            ? 'q.created_at ASC'
            : params.sort === 'relevance_desc'
                ? 'COALESCE(q.l3_relevance, q.l2_relevance, 0) DESC'
                : 'q.created_at DESC';

        const offset = (params.page - 1) * params.per_page;

        const countStmt = this.db.prepare(`SELECT COUNT(*) AS count FROM quarantine_log q ${where}`);
        const total = (countStmt.get(...args) as { count: number }).count;

        const dataStmt = this.db.prepare(`
            SELECT q.*, p.platform, p.author_handle, p.author_display_name,
                   SUBSTR(p.content_text, 1, 500) AS content_text,
                   p.content_lang, p.raw_url, p.created_at AS post_created_at,
                   p.scraped_at
            FROM quarantine_log q
            JOIN posts p ON q.post_id = p.id
            ${where}
            ORDER BY ${orderBy}
            LIMIT ? OFFSET ?
        `);
        const items = dataStmt.all(...args, params.per_page, offset) as Array<Record<string, unknown>>;

        return { items, total };
    }

    /** Get quarantine statistics. */
    getQuarantineStats(tab?: 'review' | 'technical' | 'all'): {
        total: number;
        by_level: Record<string, number>;
        by_reason: Record<string, number>;
        rescued_count: number;
    } {
        this.ensureOpen();

        let tabFilter = '';
        if (tab === 'review') {
            tabFilter = "WHERE (filter_level IN ('L2','L3') OR (filter_level='L1' AND rejection_reason IN ('blocklist_keyword','keyword_block')))";
        } else if (tab === 'technical') {
            tabFilter = "WHERE (filter_level='L1' AND rejection_reason NOT IN ('blocklist_keyword','keyword_block'))";
        }

        const total = (this.db.prepare(`SELECT COUNT(*) AS c FROM quarantine_log ${tabFilter}`).get() as { c: number }).c;
        const rescued_count = (this.db.prepare(`SELECT COUNT(*) AS c FROM quarantine_log ${tabFilter ? tabFilter + ' AND rescued = 1' : 'WHERE rescued = 1'}`).get() as { c: number }).c;

        const levelRows = this.db.prepare(
            `SELECT filter_level, COUNT(*) AS c FROM quarantine_log ${tabFilter} GROUP BY filter_level`
        ).all() as Array<{ filter_level: string; c: number }>;
        const by_level: Record<string, number> = {};
        for (const row of levelRows) by_level[row.filter_level] = row.c;

        const reasonRows = this.db.prepare(
            `SELECT rejection_reason, COUNT(*) AS c FROM quarantine_log ${tabFilter} GROUP BY rejection_reason`
        ).all() as Array<{ rejection_reason: string; c: number }>;
        const by_reason: Record<string, number> = {};
        for (const row of reasonRows) by_reason[row.rejection_reason] = row.c;

        return { total, by_level, by_reason, rescued_count };
    }

    /** Rescue a quarantine entry: set rescued=true, rescued_at=NOW(). Returns post_id. */
    rescueQuarantinePost(quarantineId: number): { postId: string } {
        this.ensureOpen();
        const row = this.db.prepare(
            'SELECT id, post_id, rejection_reason FROM quarantine_log WHERE id = ?'
        ).get(quarantineId) as { id: number; post_id: string; rejection_reason: string } | undefined;

        if (!row) {
            throw new Error(`Quarantine entry ${quarantineId} not found`);
        }

        this.db.prepare(
            "UPDATE quarantine_log SET rescued = 1, rescued_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
        ).run(quarantineId);

        return { postId: row.post_id };
    }

    /** Delete old non-rescued quarantine entries. Returns count of deleted rows. */
    cleanupQuarantine(retentionDays: number): { deleted: number } {
        this.ensureOpen();
        const result = this.db.prepare(
            "DELETE FROM quarantine_log WHERE rescued = 0 AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ? || ' days')"
        ).run(retentionDays);
        return { deleted: result.changes };
    }

    /** Get count of review-worthy quarantine entries (for badge). */
    getQuarantineBadgeCount(since?: string): number {
        this.ensureOpen();
        let sql = "SELECT COUNT(*) AS c FROM quarantine_log WHERE rescued = 0 AND (filter_level IN ('L2','L3') OR (filter_level='L1' AND rejection_reason IN ('blocklist_keyword','keyword_block')))";
        const args: unknown[] = [];
        if (since) {
            sql += ' AND created_at > ?';
            args.push(since);
        }
        return (this.db.prepare(sql).get(...args) as { c: number }).c;
    }

    // ── Shell 13: Comments ────────────────────────────────────

    /** Insert a scraped comment. Uses INSERT OR IGNORE for dedup. */
    insertComment(comment: {
        id: string;
        post_id: string;
        author_handle: string;
        author_display_name: string;
        author_verified: boolean;
        text: string;
        likes: number;
        created_at: string;
        is_reply_to: string | null;
        depth: number;
    }): void {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT OR IGNORE INTO comments
            (id, post_id, author_handle, author_display_name, author_verified,
             text, likes, created_at, is_reply_to, depth)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            comment.id,
            comment.post_id,
            comment.author_handle,
            comment.author_display_name,
            comment.author_verified ? 1 : 0,
            comment.text,
            comment.likes,
            comment.created_at,
            comment.is_reply_to,
            comment.depth,
        );
    }

    /** Get all comments for a post, ordered by likes descending. */
    getCommentsForPost(postId: string): CommentRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            'SELECT * FROM comments WHERE post_id = ? ORDER BY likes DESC'
        );
        return stmt.all(postId) as CommentRow[];
    }

    // ── Shell 13: Outbound Queue ──────────────────────────────

    /** Insert a new outbound queue entry. Returns the new id (lastInsertRowid). */
    insertOutboundEntry(entry: {
        platform: string;
        target_post_id: string;
        target_comment_id: string | null;
        proposed_text: string;
        confidence: number | null;
        viewpoint_topic: string | null;
        filter_report: string | null;
    }): number {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT INTO outbound_queue
            (platform, target_post_id, target_comment_id, proposed_text,
             confidence, viewpoint_topic, filter_report)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const result = stmt.run(
            entry.platform,
            entry.target_post_id,
            entry.target_comment_id,
            entry.proposed_text,
            entry.confidence,
            entry.viewpoint_topic,
            entry.filter_report,
        );
        return Number(result.lastInsertRowid);
    }

    /** Get a single outbound queue entry by id. Returns null if not found. */
    getOutboundEntry(id: number): OutboundQueueRow | null {
        this.ensureOpen();
        const stmt = this.db.prepare('SELECT * FROM outbound_queue WHERE id = ?');
        return (stmt.get(id) as OutboundQueueRow | undefined) ?? null;
    }

    /** Partial update of an outbound queue entry. */
    updateOutboundEntry(id: number, updates: Partial<{
        final_text: string;
        status: string;
        filter_report: string;
        operator_approved_at: string;
        sent_at: string;
        error_message: string;
    }>): void {
        this.ensureOpen();
        const setClauses: string[] = [];
        const args: unknown[] = [];

        if (updates.final_text !== undefined) {
            setClauses.push('final_text = ?');
            args.push(updates.final_text);
        }
        if (updates.status !== undefined) {
            setClauses.push('status = ?');
            args.push(updates.status);
        }
        if (updates.filter_report !== undefined) {
            setClauses.push('filter_report = ?');
            args.push(updates.filter_report);
        }
        if (updates.operator_approved_at !== undefined) {
            setClauses.push('operator_approved_at = ?');
            args.push(updates.operator_approved_at);
        }
        if (updates.sent_at !== undefined) {
            setClauses.push('sent_at = ?');
            args.push(updates.sent_at);
        }
        if (updates.error_message !== undefined) {
            setClauses.push('error_message = ?');
            args.push(updates.error_message);
        }

        if (setClauses.length === 0) return;

        args.push(id);
        const stmt = this.db.prepare(
            `UPDATE outbound_queue SET ${setClauses.join(', ')} WHERE id = ?`
        );
        stmt.run(...args);
    }

    /** Get all pending outbound queue entries. */
    getPendingOutbound(): OutboundQueueRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "SELECT * FROM outbound_queue WHERE status = 'pending' ORDER BY created_at DESC"
        );
        return stmt.all() as OutboundQueueRow[];
    }

    /** Get outbound queue history (all statuses, last N days). Default 7 days. */
    getOutboundHistory(days: number = 7): OutboundQueueRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "SELECT * FROM outbound_queue WHERE created_at > datetime('now', '-' || ? || ' days') ORDER BY created_at DESC"
        );
        return stmt.all(days) as OutboundQueueRow[];
    }

    /**
     * Get count of outbound entries in the last 24h rolling window.
     * Only counts 'sent' and 'approved' statuses (not pending/discarded).
     */
    getDailyOutboundCount(): number {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "SELECT COUNT(*) AS count FROM outbound_queue WHERE created_at > datetime('now', '-24 hours') AND status IN ('sent', 'approved')"
        );
        return (stmt.get() as { count: number }).count;
    }

    // ── Shell 13: Write Audit Log ─────────────────────────────

    /** Insert a write audit log entry. Append-only — no update/delete methods. */
    insertWriteAuditLog(entry: {
        outbound_id: number;
        action: string;
        details?: string;
    }): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            'INSERT INTO write_audit_log (outbound_id, action, details) VALUES (?, ?, ?)'
        );
        stmt.run(entry.outbound_id, entry.action, entry.details ?? null);
    }

    /** Get all write audit log entries for an outbound entry. */
    getWriteAuditLog(outboundId: number): WriteAuditLogRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            'SELECT * FROM write_audit_log WHERE outbound_id = ? ORDER BY created_at ASC'
        );
        return stmt.all(outboundId) as WriteAuditLogRow[];
    }

    // ── Shell 15: Mobile Devices ─────────────────────────────

    createMobileDevice(input: {
        id: string;
        device_name: string;
        token_hash: string;
        token_prefix: string;
        scopes: string[];
        expires_at: string | null;
    }): void {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            INSERT INTO mobile_devices (id, device_name, token_hash, token_prefix, scopes_json, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            input.id,
            input.device_name,
            input.token_hash,
            input.token_prefix,
            JSON.stringify(input.scopes),
            input.expires_at,
        );
    }

    listMobileDevices(): MobileDeviceRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            `SELECT * FROM mobile_devices ORDER BY created_at DESC`,
        );
        return stmt.all() as MobileDeviceRow[];
    }

    getMobileDevice(id: string): MobileDeviceRow | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`SELECT * FROM mobile_devices WHERE id = ?`);
        return (stmt.get(id) as MobileDeviceRow | undefined) ?? null;
    }

    findActiveMobileDeviceByPrefix(prefix: string): MobileDeviceRow | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT * FROM mobile_devices
            WHERE token_prefix = ?
              AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > datetime('now'))
        `);
        return (stmt.get(prefix) as MobileDeviceRow | undefined) ?? null;
    }

    findActiveMobileDeviceByName(name: string): MobileDeviceRow | null {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT * FROM mobile_devices
            WHERE device_name = ? AND revoked_at IS NULL
        `);
        return (stmt.get(name) as MobileDeviceRow | undefined) ?? null;
    }

    touchMobileDeviceLastUsed(id: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            `UPDATE mobile_devices SET last_used_at = datetime('now') WHERE id = ?`,
        );
        stmt.run(id);
    }

    revokeMobileDevice(id: string): boolean {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            UPDATE mobile_devices SET revoked_at = datetime('now')
            WHERE id = ? AND revoked_at IS NULL
        `);
        return stmt.run(id).changes > 0;
    }

    markRotationPending(id: string, code: string | null): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            `UPDATE mobile_devices SET rotation_pending = 1, rotation_code = ? WHERE id = ?`,
        );
        stmt.run(code, id);
    }

    clearRotationPending(id: string): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            `UPDATE mobile_devices SET rotation_pending = 0, rotation_code = NULL WHERE id = ?`,
        );
        stmt.run(id);
    }

    setMobileDeviceExpiresAt(id: string, expiresAt: string | null): void {
        this.ensureOpen();
        const stmt = this.db.prepare(
            `UPDATE mobile_devices SET expires_at = ? WHERE id = ?`,
        );
        stmt.run(expiresAt, id);
    }

    /**
     * Atomic rotation: rename old device (freeing the active-name slot),
     * cap its expires_at to enable overlap, clear rotation_pending, and
     * insert the new device row under the original name.
     *
     * All four writes are one transaction — partial application would leave
     * the unique-active-name index or the overlap promise broken.
     */
    rotateMobileDevice(input: {
        old_id: string;
        old_rename_to: string;
        old_capped_expires_at: string;
        new_row: {
            id: string;
            device_name: string;
            token_hash: string;
            token_prefix: string;
            scopes: string[];
            expires_at: string | null;
        };
    }): void {
        this.ensureOpen();
        const tx = this.db.transaction(() => {
            this.db
                .prepare(
                    `UPDATE mobile_devices
                        SET device_name = ?, expires_at = ?,
                            rotation_pending = 0, rotation_code = NULL
                      WHERE id = ?`,
                )
                .run(input.old_rename_to, input.old_capped_expires_at, input.old_id);
            this.db
                .prepare(
                    `INSERT INTO mobile_devices
                        (id, device_name, token_hash, token_prefix, scopes_json, expires_at)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    input.new_row.id,
                    input.new_row.device_name,
                    input.new_row.token_hash,
                    input.new_row.token_prefix,
                    JSON.stringify(input.new_row.scopes),
                    input.new_row.expires_at,
                );
        });
        tx.immediate();
    }

    // ── Shell 15: feed_version ───────────────────────────────

    /** Read the current feed version counter. */
    getFeedVersion(): number {
        this.ensureOpen();
        const stmt = this.db.prepare(`SELECT counter FROM feed_version WHERE id = 1`);
        const row = stmt.get() as { counter: number } | undefined;
        return row?.counter ?? 0;
    }

    /**
     * Atomically flip a post to final_status='shown' and bump feed_version.
     * Wraps both writes in a single BEGIN IMMEDIATE transaction so the counter
     * and shown_at_version always advance together. Returns the new version.
     *
     * IMPORTANT: callers must complete all long-running work (scrape/LLM/filter)
     * BEFORE invoking this. No non-SQLite I/O inside the transaction.
     */
    markPostShownWithVersion(postId: string): number {
        this.ensureOpen();
        const tx = this.db.transaction((pid: string): number => {
            this.db
                .prepare(`UPDATE feed_version SET counter = counter + 1 WHERE id = 1`)
                .run();
            const counterRow = this.db
                .prepare(`SELECT counter FROM feed_version WHERE id = 1`)
                .get() as { counter: number };
            const newCounter = counterRow.counter;
            this.db
                .prepare(
                    `UPDATE filter_results
                       SET final_status = 'shown',
                           shown_at_version = ?
                     WHERE post_id = ?`,
                )
                .run(newCounter, pid);
            return newCounter;
        });
        return tx.immediate(postId);
    }

    /**
     * Get posts with final_status='shown' since a given feed_version.
     * Ordered by shown_at_version ascending; used for ?since=<N> incremental sync.
     */
    getShownPostsSince(sinceVersion: number, limit: number): PostWithResult[] {
        this.ensureOpen();
        const stmt = this.db.prepare(`
            SELECT p.*, fr.cycle_id, fr.l1_passed, fr.l1_reason, fr.l2_category,
                   fr.l2_sentiment, fr.l2_confidence, fr.l3_relevance, fr.l3_summary,
                   fr.l3_reason, fr.final_status, fr.failure_count, fr.processed_at,
                   fr.shown_at_version
            FROM posts p
            JOIN filter_results fr ON p.id = fr.post_id
            WHERE fr.final_status = 'shown' AND fr.shown_at_version > ?
            ORDER BY fr.shown_at_version ASC
            LIMIT ?
        `);
        return stmt.all(sinceVersion, limit) as PostWithResult[];
    }

    // ── Shell 17: Onboarding wizard seed tracking ────────────────

    /**
     * Insert a seed row, or silently skip if (kind, key) already present.
     * Idempotent by design so re-applying the same archetype is a no-op.
     * Returns true if a new row was inserted.
     */
    insertOnboardingSeed(kind: OnboardingSeedRow["kind"], key: string, archetypeId: string): boolean {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "INSERT OR IGNORE INTO onboarding_seeds (kind, key, archetype_id) VALUES (?, ?, ?)",
        );
        const info = stmt.run(kind, key, archetypeId);
        return info.changes > 0;
    }

    getOnboardingSeedsByArchetype(archetypeId: string): OnboardingSeedRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "SELECT id, kind, key, archetype_id, seeded_at FROM onboarding_seeds WHERE archetype_id = ? ORDER BY id",
        );
        return stmt.all(archetypeId) as OnboardingSeedRow[];
    }

    getOnboardingSeedsByKind(kind: OnboardingSeedRow["kind"]): OnboardingSeedRow[] {
        this.ensureOpen();
        const stmt = this.db.prepare(
            "SELECT id, kind, key, archetype_id, seeded_at FROM onboarding_seeds WHERE kind = ? ORDER BY id",
        );
        return stmt.all(kind) as OnboardingSeedRow[];
    }

    deleteOnboardingSeedsByArchetype(archetypeId: string): number {
        this.ensureOpen();
        const stmt = this.db.prepare("DELETE FROM onboarding_seeds WHERE archetype_id = ?");
        return stmt.run(archetypeId).changes;
    }

    /**
     * Upsert a source_priorities row. Returns the row id (existing or new).
     * Uses UNIQUE(platform, source_type, source_id) for idempotency.
     */
    upsertSourcePriority(row: {
        platform: string;
        source_type: "account" | "list";
        source_id: string;
        name: string;
        priority: "high" | "medium" | "low" | "never_filter";
        boost: number;
    }): number {
        this.ensureOpen();
        const existing = this.db
            .prepare(
                "SELECT id FROM source_priorities WHERE platform = ? AND source_type = ? AND source_id = ?",
            )
            .get(row.platform, row.source_type, row.source_id) as { id: number } | undefined;
        if (existing) return existing.id;
        const info = this.db
            .prepare(
                "INSERT INTO source_priorities (platform, source_type, source_id, name, priority, boost) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .run(row.platform, row.source_type, row.source_id, row.name, row.priority, row.boost);
        return Number(info.lastInsertRowid);
    }

    deleteSourcePriorityById(id: number): boolean {
        this.ensureOpen();
        return this.db.prepare("DELETE FROM source_priorities WHERE id = ?").run(id).changes > 0;
    }

    /** Expose the raw better-sqlite3 handle for onboarding applier transactions. */
    getRawDb(): Database.Database {
        this.ensureOpen();
        return this.db;
    }
}
