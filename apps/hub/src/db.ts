import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentEdgeRecord,
  AgentRunRecord,
  AgentStatus,
  ChatAttachment,
  DomainName,
  ProposalStatus,
  ProviderId,
  ResearchAutomationMeta,
  ResearchModelSlot,
  ResearchCitation,
  ResearchMessageRecord,
  ResearchRunRecord,
  ResearchSourceRecord,
  ResearchTopicRecord,
  ResearchTopicSummary,
  SessionRecord,
  SkillRecord,
  UsageEventRecord,
  VaultNoteRecord,
} from './types.js';

import type { AutomationRecord, AutomationRunRecord, AutomationStepRunRecord } from './automation/types.js';
import { redactSecrets } from './guard.js';
import type { ParsedSection } from './vault/memoryIndexer.js';

export interface MemoryCandidateRecord {
  id: number;
  domain: DomainName;
  project_id: string;
  session_id: string;
  memory_type: string;
  title: string;
  summary: string;
  paths_json: string;
  detail: string;
  created_at: string;
  consumed_at: string | null;
}

export interface NoteEmbedding {
  note_id: string;
  header_hash: string;
  model: string;
  dims: number;
  vector: Uint8Array;
  updated_at: string;
}

const automationColumns = {
  automations: [
    'name', 'description', 'domain', 'project_id', 'enabled', 'trigger_json', 'steps_json', 'limiter_json',
    'concurrency_policy', 'on_lock_policy', 'notify_policy', 'next_run_at', 'last_run_at', 'last_run_status',
    'last_run_id', 'unread_failures', 'created_at', 'updated_at',
  ],
  automation_runs: [
    'automation_id', 'trigger_kind', 'trigger_meta_json', 'status', 'dry_run', 'has_changes', 'summary',
    'error', 'total_tokens_in', 'total_tokens_out', 'token_source', 'token_limit_preset',
    'token_limit_scope', 'token_limit_max', 'token_limit_prior_used', 'limit_reached',
    'limit_reached_step_id', 'duration_ms', 'started_at', 'finished_at',
  ],
  automation_step_runs: [
    'run_id', 'step_id', 'step_index', 'step_name', 'step_type', 'status', 'input_json', 'output_json',
    'logs_text', 'provider', 'model', 'tokens_in', 'tokens_out', 'token_source', 'duration_ms', 'error',
    'started_at', 'finished_at',
  ],
};

export function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

export interface UsageBreakdownRow {
  key: string;
  label: string;
  provider: ProviderId;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface SkillUsageStateRow {
  slug: string;
  remote_runs: number;
  remote_successes: number;
  remote_last_used_at: string | null;
  local_pending_runs: number;
  local_pending_successes: number;
  local_last_used_at: string | null;
  oldest_pending_at: string | null;
}

export interface SkillsSyncMetaRow {
  singleton: number;
  state: string;
  head_sha: string | null;
  ahead_count: number;
  behind_count: number;
  last_synced_at: string | null;
  last_metrics_flush_at: string | null;
  last_metrics_flush_date: string | null;
  last_error: string | null;
  conflict_json: string | null;
}

export interface SkillCacheInput {
  id: string;
  slug: string;
  name: string;
  description?: string;
  version: string;
  source?: string;
  role: string;
  domains: DomainName[];
  requiredMcps: string[];
  promptTemplate: string;
  enabled?: boolean;
  verified: boolean;
  reviewScore: string;
  reviewNotes: string;
  updatedAt?: string | null;
  gitSha?: string | null;
  sourceSha?: string | null;
}

export class HubDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  // Credentials restored from disk stay suspended until hc verifies their owners.
  readonly unverifiedMcpRuns = new Set<string>();
  onMcpCleanup?: (sessionId: string, runId?: string) => void;
  onMcpSessionInvalidated?: (sessionId: string) => void;

  constructor(stateDir?: string, mode: 'hub' | 'vault' = 'hub') {
    const dir = expandHome(stateDir || process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(dir, 'hub.db');

    this.db = new DatabaseSync(this.dbPath);
    try {
      fs.chmodSync(this.dbPath, 0o600);
    } catch {
      // Ignore on filesystems without POSIX chmod
    }
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (mode === 'vault') {
      this.migrateVault();
      return;
    }
    this.migrate();
  }

  // Use a fixed column allowlist for both partial updates and inserts with SQLite defaults.
  private writeAutomationRow(table: keyof typeof automationColumns, id: string, fields: object, insert: boolean) {
    const columns: string[] = [];
    const values: (string | number | null)[] = [];
    for (const column of automationColumns[table]) {
      if (!Object.hasOwn(fields, column)) continue;
      let value = Reflect.get(fields, column);
      if (value === undefined) continue;
      if (!insert && ['automation_id', 'run_id', 'created_at'].includes(column)) continue;
      if (typeof value === 'string' && ['logs_text', 'error', 'summary'].includes(column)) {
        value = redactSecrets(value);
        if (column === 'logs_text' && Buffer.byteLength(value) > 65536) {
          value = Buffer.from(value).subarray(0, 65536).toString('utf8').replace(/\uFFFD$/, '');
        }
      }
      columns.push(column);
      values.push(value);
    }
    if (!columns.length) return;
    if (insert) {
      this.db.prepare(`INSERT INTO ${table} (id, ${columns.join(', ')})
        VALUES (?, ${columns.map(() => '?').join(', ')})`).run(id, ...values);
    } else {
      const sets = columns.map(column => `${column} = ?`);
      this.db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    }
  }

  listAutomations(): AutomationRecord[] {
    return this.db.prepare(`SELECT * FROM automations
      ORDER BY name COLLATE NOCASE, id`).all() as unknown as AutomationRecord[];
  }

  getAutomation(id: string): AutomationRecord | null {
    return (this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as unknown as AutomationRecord) ?? null;
  }

  createAutomation(input: Partial<AutomationRecord> & Pick<AutomationRecord, 'name' | 'trigger_json'>) {
    const id = input.id ?? `auto-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.writeAutomationRow('automations', id, { created_at: now, updated_at: now, ...input }, true);
    return this.getAutomation(id)!;
  }

  updateAutomation(id: string, patch: Partial<Omit<AutomationRecord, 'id' | 'created_at'>>) {
    this.writeAutomationRow('automations', id, { ...patch, updated_at: new Date().toISOString() }, false);
    return this.getAutomation(id);
  }

  deleteAutomation(id: string) {
    return this.db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes > 0;
  }

  listDueAutomations(now = new Date().toISOString()): AutomationRecord[] {
    return this.db.prepare(`SELECT * FROM automations WHERE enabled = 1 AND next_run_at <= ?
      ORDER BY next_run_at, id`).all(now) as unknown as AutomationRecord[];
  }

  advanceNextRunAt(id: string, expected: string, next: string | null): boolean {
    if (next !== null && !(Date.parse(next) > Date.parse(expected))) throw new Error('Schedule must advance');
    return this.db.prepare(`UPDATE automations SET next_run_at = ?
      WHERE id = ? AND enabled = 1 AND next_run_at = ?`).run(next, id, expected).changes > 0;
  }

  createAutomationRun(input: Partial<AutomationRunRecord> & Pick<AutomationRunRecord, 'automation_id' | 'trigger_kind'>) {
    const id = input.id ?? `arun-${crypto.randomUUID()}`;
    this.writeAutomationRow('automation_runs', id, {
      status: 'queued', started_at: new Date().toISOString(), ...input,
    }, true);
    return this.getAutomationRun(id)!;
  }

  updateAutomationRun(id: string, patch: Partial<Omit<AutomationRunRecord, 'id' | 'automation_id'>>) {
    this.writeAutomationRow('automation_runs', id, patch, false);
    return this.getAutomationRun(id);
  }

  getAutomationRun(id: string): AutomationRunRecord | null {
    return (this.db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as unknown as AutomationRunRecord) ?? null;
  }

  listAutomationRuns(options: {
    automationId?: string; status?: AutomationRunRecord['status']; limit?: number;
  } = {}): AutomationRunRecord[] {
    const { automationId, status, limit = 50 } = options;
    return this.db.prepare(`SELECT r.* FROM automation_runs r
      WHERE (? IS NULL OR r.automation_id = ?) AND (? IS NULL OR r.status = ?)
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`).all(
      automationId ?? null, automationId ?? null,
      status ?? null, status ?? null, Math.max(0, limit),
    ) as unknown as AutomationRunRecord[];
  }

  createAutomationStepRun(input: Partial<AutomationStepRunRecord> &
    Pick<AutomationStepRunRecord, 'run_id' | 'step_id' | 'step_index' | 'step_name' | 'step_type'>) {
    const id = input.id ?? `astep-${crypto.randomUUID()}`;
    this.writeAutomationRow('automation_step_runs', id, { status: 'pending', ...input }, true);
    return this.getAutomationStepRun(id)!;
  }

  updateAutomationStepRun(id: string, patch: Partial<Omit<AutomationStepRunRecord, 'id' | 'run_id'>>) {
    this.writeAutomationRow('automation_step_runs', id, patch, false);
    return this.getAutomationStepRun(id);
  }

  getAutomationStepRun(id: string): AutomationStepRunRecord | null {
    return (this.db.prepare('SELECT * FROM automation_step_runs WHERE id = ?').get(id) as unknown as AutomationStepRunRecord) ?? null;
  }

  listAutomationStepRuns(runId: string): AutomationStepRunRecord[] {
    return this.db.prepare('SELECT * FROM automation_step_runs WHERE run_id = ? ORDER BY step_index, rowid')
      .all(runId) as unknown as AutomationStepRunRecord[];
  }

  sumAutomationTokensSince(automationId: string, since: string, excludeRunId?: string): number {
    const row = this.db.prepare(`SELECT coalesce(sum(total_tokens_in + total_tokens_out), 0) AS used
      FROM automation_runs WHERE automation_id = ? AND started_at >= ? AND dry_run = 0
      AND (? IS NULL OR id <> ?)`).get(automationId, since, excludeRunId ?? null, excludeRunId ?? null);
    return Number(row!.used);
  }

  markInFlightRunsFailedOnBoot(): number {
    const error = 'Hub restarted while automation run was in progress';
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE automation_step_runs SET status = 'failed', error = ?, finished_at = ?
        WHERE status IN ('pending', 'running') AND run_id IN (
          SELECT id FROM automation_runs WHERE status IN ('queued', 'running')
        )`).run(error, now);
      this.db.prepare(`UPDATE automations SET last_run_status = 'failed', unread_failures = unread_failures + 1
        WHERE last_run_id IN (SELECT id FROM automation_runs WHERE status IN ('queued', 'running') AND dry_run = 0)`).run();
      const result = this.db.prepare(`UPDATE automation_runs SET status = 'failed', error = ?, finished_at = ?
        WHERE status IN ('queued', 'running')`).run(error, now);
      this.db.exec('COMMIT');
      return Number(result.changes);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  pruneOldAutomationRuns(retentionDays: number, now = new Date()): number {
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) throw new Error('Invalid retention period');
    const cutoff = (days: number) => new Date(now.getTime() - days * 86400000).toISOString();
    const result = this.db.prepare(`WITH ranked AS (
      SELECT r.id, r.started_at, r.status, r.token_limit_scope,
        CASE WHEN json_valid(a.limiter_json) THEN json_extract(a.limiter_json, '$.scope') END AS scope,
        row_number() OVER (PARTITION BY automation_id ORDER BY started_at DESC, r.rowid DESC) AS position
      FROM automation_runs r JOIN automations a ON a.id = r.automation_id
    )
    DELETE FROM automation_runs WHERE id IN (
      SELECT id FROM ranked WHERE position > 5 AND status NOT IN ('queued', 'running')
        AND started_at < CASE WHEN scope = 'weekly' OR token_limit_scope = 'weekly' THEN ? ELSE ? END
    )`).run(cutoff(Math.max(7, retentionDays)), cutoff(retentionDays));
    return Number(result.changes);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_instructions (
        domain TEXT NOT NULL, project_id TEXT NOT NULL, body TEXT NOT NULL, approved_at TEXT NOT NULL,
        PRIMARY KEY (domain, project_id)
      );
      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        domain TEXT NOT NULL DEFAULT 'PERSONAL',
        project_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        trigger_json TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        limiter_json TEXT NOT NULL DEFAULT '{}',
        concurrency_policy TEXT NOT NULL DEFAULT 'skip',
        on_lock_policy TEXT NOT NULL DEFAULT 'run_non_agent',
        notify_policy TEXT NOT NULL DEFAULT 'on_error',
        next_run_at TEXT,
        last_run_at TEXT,
        last_run_status TEXT,
        last_run_id TEXT,
        unread_failures INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL,
        trigger_meta_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL,
        dry_run INTEGER NOT NULL DEFAULT 0,
        has_changes INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        error TEXT,
        total_tokens_in INTEGER NOT NULL DEFAULT 0,
        total_tokens_out INTEGER NOT NULL DEFAULT 0,
        token_source TEXT NOT NULL DEFAULT 'exact',
        token_limit_preset TEXT,
        token_limit_scope TEXT,
        token_limit_max INTEGER,
        token_limit_prior_used INTEGER NOT NULL DEFAULT 0,
        limit_reached INTEGER NOT NULL DEFAULT 0,
        limit_reached_step_id TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS automation_step_runs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        step_name TEXT NOT NULL,
        step_type TEXT NOT NULL,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        output_json TEXT NOT NULL DEFAULT '{}',
        logs_text TEXT NOT NULL DEFAULT '',
        provider TEXT,
        model TEXT,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        token_source TEXT NOT NULL DEFAULT 'exact',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_automations_due
        ON automations(enabled, next_run_at) WHERE enabled = 1 AND next_run_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_automation_runs_auto
        ON automation_runs(automation_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_automation_runs_window
        ON automation_runs(automation_id, started_at, dry_run);
      CREATE INDEX IF NOT EXISTS idx_automation_step_runs_run
        ON automation_step_runs(run_id, step_index ASC);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        description_locked INTEGER NOT NULL DEFAULT 0,
        project_id TEXT NOT NULL,
        project_domain TEXT,
        workspace_mode TEXT NOT NULL DEFAULT 'project',
        machine_id TEXT,
        machine_target TEXT,
        worktree_enabled INTEGER NOT NULL DEFAULT 1,
        worktree_branch TEXT,
        worktree_path TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        archived_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS session_handoffs (
        session_id TEXT PRIMARY KEY,
        prompt TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        herdr_id TEXT NOT NULL,
        parent_agent_id TEXT,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS mcp_launches (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        vault_hash TEXT UNIQUE,
        builtins_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS mcp_notices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        launch_id TEXT NOT NULL REFERENCES mcp_launches(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL,
        declined INTEGER NOT NULL,
        UNIQUE(launch_id, connection_id)
      );
      CREATE TABLE IF NOT EXISTS agent_tokens (
        token_hash TEXT PRIMARY KEY,
        run_id TEXT UNIQUE NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        herdr_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS agent_mcp_grants (
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        herdr_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (session_id, herdr_id, connection_id)
      );
      CREATE TRIGGER IF NOT EXISTS invalidate_mcp_identity
        AFTER UPDATE OF role, herdr_id, session_id ON agent_runs
        WHEN OLD.role <> NEW.role OR OLD.herdr_id <> NEW.herdr_id OR OLD.session_id <> NEW.session_id
        BEGIN
          DELETE FROM agent_tokens WHERE run_id = OLD.id;
          DELETE FROM agent_mcp_grants WHERE run_id = OLD.id;
        END;
      CREATE TABLE IF NOT EXISTS session_mcp_requests (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL,
        source TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        decided_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS pending_connection_request
        ON session_mcp_requests(session_id, connection_id) WHERE status = 'pending';

      CREATE TABLE IF NOT EXISTS agent_edges (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        from_agent_id TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        edge_type TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        version TEXT NOT NULL DEFAULT '1.0.0',
        source TEXT NOT NULL DEFAULT 'git',
        role TEXT NOT NULL DEFAULT 'implementer',
        domains_json TEXT NOT NULL DEFAULT '["WORK","PERSONAL","EXTRAS"]',
        required_mcps_json TEXT NOT NULL DEFAULT '["herdr-core"]',
        prompt_template TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        verified INTEGER NOT NULL DEFAULT 1,
        review_score TEXT NOT NULL DEFAULT '95/100',
        review_notes TEXT NOT NULL DEFAULT '',
        runs_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT,
        updated_at TEXT,
        git_sha TEXT,
        source_sha TEXT
      );

      CREATE TABLE IF NOT EXISTS skill_usage_state (
        slug TEXT PRIMARY KEY,
        remote_runs INTEGER NOT NULL DEFAULT 0,
        remote_successes INTEGER NOT NULL DEFAULT 0,
        remote_last_used_at TEXT,
        local_pending_runs INTEGER NOT NULL DEFAULT 0,
        local_pending_successes INTEGER NOT NULL DEFAULT 0,
        local_last_used_at TEXT,
        oldest_pending_at TEXT
      );

      CREATE TABLE IF NOT EXISTS skills_sync_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        state TEXT NOT NULL DEFAULT 'idle',
        head_sha TEXT,
        ahead_count INTEGER NOT NULL DEFAULT 0,
        behind_count INTEGER NOT NULL DEFAULT 0,
        last_synced_at TEXT,
        last_metrics_flush_at TEXT,
        last_metrics_flush_date TEXT,
        last_error TEXT,
        conflict_json TEXT
      );

      CREATE TABLE IF NOT EXISTS research_topics (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        query_prompt TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT 'gemini-api',
        model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
        grounding_enabled INTEGER NOT NULL DEFAULT 1,
        tracking_enabled INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        brief_markdown TEXT NOT NULL DEFAULT '',
        sources_json TEXT NOT NULL DEFAULT '[]',
        last_refreshed_at TEXT,
        unread_updates INTEGER NOT NULL DEFAULT 0,
        automation_meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS research_runs (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL REFERENCES research_topics(id) ON DELETE CASCADE,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        grounding_used INTEGER NOT NULL DEFAULT 0,
        since_at TEXT,
        has_new_info INTEGER NOT NULL DEFAULT 0,
        delta_summary TEXT NOT NULL DEFAULT '',
        brief_snapshot TEXT NOT NULL DEFAULT '',
        new_sources_json TEXT NOT NULL DEFAULT '[]',
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS research_messages (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL REFERENCES research_topics(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES research_runs(id) ON DELETE SET NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        citations_json TEXT NOT NULL DEFAULT '[]',
        search_queries_json TEXT NOT NULL DEFAULT '[]',
        provider TEXT,
        model TEXT,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_research_messages_topic ON research_messages(topic_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_research_runs_topic ON research_runs(topic_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'PERSONAL',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    // The `gemini` provider was folded into Antigravity (`gemini-neon`).
    this.db.exec(`
      UPDATE agent_runs SET provider = 'gemini-neon' WHERE provider = 'gemini';
    `);

    // One-time idempotent migration from legacy `research_sessions` into normalized `research_topics` + `research_messages`.
    this.migrateLegacyResearchSessions();

    const agentCols = this.db.prepare('PRAGMA table_info(agent_runs)').all();
    if (!agentCols.some(c => c.name === 'error_acked_at')) {
      this.db.exec('ALTER TABLE agent_runs ADD COLUMN error_acked_at TEXT');
    }
    if (!agentCols.some(c => c.name === 'effort')) {
      this.db.exec('ALTER TABLE agent_runs ADD COLUMN effort TEXT');
    }

    const topicCols = this.db.prepare('PRAGMA table_info(research_topics)').all() as Array<{ name: string }>;
    if (!topicCols.some((c) => c.name === 'model_slot')) {
      this.db.exec("ALTER TABLE research_topics ADD COLUMN model_slot TEXT NOT NULL DEFAULT ''");
    }

    const sessionCols = this.db
      .prepare('PRAGMA table_info(sessions)')
      .all() as unknown as Array<{ name: string }>;
    const sessionColNames = new Set(sessionCols.map((c) => c.name));
    if (!sessionColNames.has('mcp_connections_json')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN mcp_connections_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!sessionColNames.has('description')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN description TEXT NOT NULL DEFAULT '';");
    }
    if (!sessionColNames.has('description_locked')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN description_locked INTEGER NOT NULL DEFAULT 0;');
    }

    if (!sessionColNames.has('archived_at')) {
      this.db.exec(`
        BEGIN;
        ALTER TABLE sessions ADD COLUMN archived_at TEXT;
        UPDATE sessions SET archived_at = updated_at WHERE status = 'archived';
        COMMIT;
      `);
    }
    if (!sessionColNames.has('workspace_mode')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN workspace_mode TEXT NOT NULL DEFAULT 'project'");
    }
    if (!sessionColNames.has('machine_id')) this.db.exec('ALTER TABLE sessions ADD COLUMN machine_id TEXT');
    if (!sessionColNames.has('machine_target')) this.db.exec('ALTER TABLE sessions ADD COLUMN machine_target TEXT');
    if (!sessionColNames.has('project_domain')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN project_domain TEXT');
    }

    this.migrateVault();

    const usageCols = this.db
      .prepare('PRAGMA table_info(usage_events)')
      .all() as unknown as Array<{ name: string }>;
    const usageColNames = new Set(usageCols.map((c) => c.name));
    if (!usageColNames.has('project_id')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN project_id TEXT;');
    }
    if (!usageColNames.has('herdr_id')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN herdr_id TEXT;');
    }
    if (!usageColNames.has('role')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN role TEXT;');
    }
    if (!usageColNames.has('cost_usd')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0;');
    }
    if (!usageColNames.has('duration_ms')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;');
    }
    if (!usageColNames.has('source')) {
      this.db.exec("ALTER TABLE usage_events ADD COLUMN source TEXT NOT NULL DEFAULT 'estimated';");
    }

    // After the column migrations: `herdr_id` is not there on an old `usage_events` table before them.
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_id, role, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_herdr ON agent_runs(herdr_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_edges_session ON agent_edges(session_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_usage_events_created ON usage_events(created_at);
      CREATE INDEX IF NOT EXISTS idx_usage_events_herdr ON usage_events(herdr_id);
    `);

    const skillCols = this.db
      .prepare('PRAGMA table_info(skills)')
      .all() as unknown as Array<{ name: string }>;
    const skillColNames = new Set(skillCols.map((c) => c.name));
    if (!skillColNames.has('description')) {
      this.db.exec("ALTER TABLE skills ADD COLUMN description TEXT NOT NULL DEFAULT '';");
    }
    if (!skillColNames.has('updated_at')) {
      this.db.exec('ALTER TABLE skills ADD COLUMN updated_at TEXT;');
    }
    if (!skillColNames.has('git_sha')) {
      this.db.exec('ALTER TABLE skills ADD COLUMN git_sha TEXT;');
    }
    if (!skillColNames.has('source_sha')) {
      this.db.exec('ALTER TABLE skills ADD COLUMN source_sha TEXT;');
    }
  }

  private migrateVault(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_notes (
        id TEXT PRIMARY KEY,
        folder TEXT NOT NULL DEFAULT 'Learnings',
        title TEXT NOT NULL,
        is_proposal INTEGER NOT NULL DEFAULT 0,
        domain TEXT NOT NULL DEFAULT 'PERSONAL',
        project_id TEXT,
        author TEXT NOT NULL DEFAULT 'kaiserdrake',
        status TEXT NOT NULL DEFAULT 'evergreen',
        version INTEGER NOT NULL DEFAULT 1,
        tags_json TEXT NOT NULL DEFAULT '[]',
        markdown TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    const vaultCols = this.db
      .prepare('PRAGMA table_info(vault_notes)')
      .all() as unknown as Array<{ name: string }>;
    const vaultColNames = new Set(vaultCols.map((c) => c.name));
    for (const [name, type] of [
      ['autosave_stamp', 'TEXT'],
      ['rel_path', 'TEXT'],
      ['disk_sha', 'TEXT'],
      ['file_status', 'TEXT'],
      ['aliases_json', 'TEXT'],
      ['origin_session_id', 'TEXT'],
      ['header_error', 'TEXT'],
      ['deleted_at', 'TEXT'],
      ['conflict', 'INTEGER NOT NULL DEFAULT 0'],
      ['conflict_copy', 'INTEGER NOT NULL DEFAULT 0'],
      ['written_version', 'INTEGER'],
      ['repair_at', 'INTEGER'],
      ['status_warning', 'INTEGER'],
      ['delete_pending', 'INTEGER'],
      ['returned_path', 'TEXT'],
      ['returned_sha', 'TEXT'],
      ['trash_path', 'TEXT'],
      ['memory_type', 'TEXT'],
      ['memory_status', 'TEXT'],
      ['paths_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['summary', "TEXT NOT NULL DEFAULT ''"],
      ['source_commit', 'TEXT'],
      ['header_hash', 'TEXT'],
      ['hit_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['last_accessed_at', 'TEXT'],
    ]) {
      if (!vaultColNames.has(name)) this.db.exec(`ALTER TABLE vault_notes ADD COLUMN ${name} ${type};`);
    }
    // The CouchDB bridge is retired. Existing databases drop its columns once; fresh ones never get them.
    for (const name of ['couch_rev', 'couch_sha']) {
      if (vaultColNames.has(name)) this.db.exec(`ALTER TABLE vault_notes DROP COLUMN ${name};`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vault_old_paths (
        note_id TEXT NOT NULL, rel_path TEXT NOT NULL, PRIMARY KEY(note_id, rel_path)
      );
      CREATE TRIGGER IF NOT EXISTS vault_track_moves AFTER UPDATE OF rel_path ON vault_notes
      WHEN OLD.rel_path IS NOT NULL AND OLD.rel_path != NEW.rel_path
      BEGIN
        INSERT INTO vault_old_paths VALUES (OLD.id, OLD.rel_path) ON CONFLICT DO NOTHING;
      END;
      CREATE TABLE IF NOT EXISTS vault_sync_conflicts (rel_path TEXT PRIMARY KEY, note_id TEXT);
      CREATE INDEX IF NOT EXISTS vault_notes_rel_path ON vault_notes (rel_path);
      CREATE INDEX IF NOT EXISTS vault_notes_memory_scope
        ON vault_notes (domain, project_id, memory_status, memory_type)
        WHERE deleted_at IS NULL AND memory_type IS NOT NULL;

      CREATE TABLE IF NOT EXISTS vault_memory_candidates (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        domain      TEXT NOT NULL,
        project_id  TEXT NOT NULL,
        session_id  TEXT NOT NULL,
        memory_type TEXT NOT NULL, -- 'gotcha' | 'module' | 'invariant' | 'adr'
        title       TEXT NOT NULL,
        summary     TEXT NOT NULL,
        paths_json  TEXT NOT NULL DEFAULT '[]',
        detail      TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL,
        consumed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS vault_memory_candidates_pending
        ON vault_memory_candidates (domain, project_id, consumed_at);

      CREATE TABLE IF NOT EXISTS vault_note_sections (
        note_id        TEXT    NOT NULL REFERENCES vault_notes(id) ON DELETE CASCADE,
        ordinal        INTEGER NOT NULL,
        level          INTEGER NOT NULL,
        heading        TEXT    NOT NULL,
        parent_heading TEXT,
        heading_path   TEXT    NOT NULL,
        byte_start     INTEGER NOT NULL,
        byte_end       INTEGER NOT NULL,
        token_est      INTEGER NOT NULL,
        PRIMARY KEY (note_id, ordinal)
      );
      CREATE INDEX IF NOT EXISTS vault_note_sections_lookup
        ON vault_note_sections (note_id, heading);

      CREATE VIRTUAL TABLE IF NOT EXISTS vault_notes_fts USING fts5(
        note_id UNINDEXED,
        title,
        summary,
        headings,
        body,
        tokenize = 'porter unicode61 tokenchars ''_-./'''
      );

      CREATE TABLE IF NOT EXISTS vault_note_embeddings (
        note_id     TEXT    PRIMARY KEY REFERENCES vault_notes(id) ON DELETE CASCADE,
        header_hash TEXT    NOT NULL,
        model       TEXT    NOT NULL,
        dims        INTEGER NOT NULL,
        vector      BLOB    NOT NULL,
        updated_at  TEXT    NOT NULL
      );
      -- Durable records have no cascading foreign keys to the disposable vault_notes index.
      CREATE TABLE IF NOT EXISTS vault_decisions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, note_id TEXT NOT NULL, domain TEXT NOT NULL,
        version INTEGER NOT NULL, body_hash TEXT NOT NULL, title TEXT NOT NULL,
        decision TEXT NOT NULL, actor TEXT NOT NULL, decided_at TEXT NOT NULL, source TEXT NOT NULL, project_id TEXT
      );
      CREATE INDEX IF NOT EXISTS vault_decisions_note ON vault_decisions(note_id, seq);
      CREATE INDEX IF NOT EXISTS vault_decisions_approval ON vault_decisions(seq) WHERE decision = 'approved';
      CREATE TRIGGER IF NOT EXISTS vault_decisions_update BEFORE UPDATE ON vault_decisions
        BEGIN SELECT RAISE(ABORT, 'append-only decision log'); END;
      CREATE TRIGGER IF NOT EXISTS vault_decisions_delete BEFORE DELETE ON vault_decisions
        BEGIN SELECT RAISE(ABORT, 'append-only decision log'); END;

      CREATE TABLE IF NOT EXISTS wiki_decision_cursor (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), seq INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wiki_jobs (
        event_key TEXT PRIMARY KEY, decision_seq INTEGER NOT NULL,
        project_id TEXT, domain TEXT NOT NULL, state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL DEFAULT 0,
        last_error TEXT, finished_at INTEGER, snapshot_name TEXT, partial INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS wiki_jobs_project_order ON wiki_jobs(domain, project_id, decision_seq);
      CREATE TABLE IF NOT EXISTS wiki_session_copies (
        event_key TEXT PRIMARY KEY REFERENCES wiki_jobs(event_key) ON DELETE CASCADE,
        session_id TEXT NOT NULL, captured_at TEXT NOT NULL, action TEXT NOT NULL,
        next_state TEXT NOT NULL, fingerprint TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS wiki_copies_session ON wiki_session_copies(session_id);
      CREATE TABLE IF NOT EXISTS wiki_replaced_pages (
        note_id TEXT PRIMARY KEY
      );

      -- Retain ownership even if a phone move occurs while the index is absent.
      CREATE TABLE IF NOT EXISTS vault_identity (
        note_id TEXT PRIMARY KEY, domain TEXT NOT NULL, rel_path TEXT, is_proposal INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO vault_identity SELECT id, domain, rel_path, is_proposal FROM vault_notes;
      CREATE TRIGGER IF NOT EXISTS vault_identity_insert AFTER INSERT ON vault_notes BEGIN
        INSERT INTO vault_identity VALUES (NEW.id, NEW.domain, NEW.rel_path, NEW.is_proposal)
          ON CONFLICT(note_id) DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS vault_identity_move AFTER UPDATE OF domain, rel_path, is_proposal ON vault_notes BEGIN
        UPDATE vault_identity SET domain=NEW.domain, rel_path=NEW.rel_path, is_proposal=NEW.is_proposal
          WHERE note_id=NEW.id;
      END;
      CREATE TABLE IF NOT EXISTS vault_note_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        rel_path TEXT,
        meta_json TEXT NOT NULL DEFAULT '{}',
        markdown TEXT NOT NULL DEFAULT '',
        sha TEXT,
        source TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        session_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS vault_note_revisions_note ON vault_note_revisions (note_id, id);
      CREATE TABLE IF NOT EXISTS vault_note_links (
        note_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (note_id, session_id)
      );
    `);
    // Once, on the upgrade away from LiveSync: remember which conflict reports it left behind.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'vault_legacy_conflicts'").get()) {
      this.db.exec(`
        CREATE TABLE vault_legacy_conflicts (rel_path TEXT PRIMARY KEY);
        INSERT INTO vault_legacy_conflicts SELECT rel_path FROM vault_sync_conflicts;
      `);
    }
    if (!this.db.prepare('PRAGMA table_info(vault_decisions)').all().some(col => col.name === 'project_id')) {
      this.db.exec('ALTER TABLE vault_decisions ADD COLUMN project_id TEXT');
    }
    if (!this.db.prepare('PRAGMA table_info(wiki_jobs)').all().some(col => col.name === 'partial')) {
      this.db.exec('ALTER TABLE wiki_jobs ADD COLUMN partial INTEGER NOT NULL DEFAULT 0');
    }

    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('vault_note_revisions') WHERE name = 'autosave_stamp'").get()) {
      this.db.exec('ALTER TABLE vault_note_revisions ADD COLUMN autosave_stamp TEXT');
    }
  }

  // ---- Sessions & Agents ----
  stopUnusedMcpPool(session: string) {
    if (!this.db.prepare('SELECT 1 FROM agent_tokens WHERE session_id=?').get(session))
      this.onMcpSessionInvalidated?.(session);
  }

  revokeSessionMcps(session: string) {
    this.onMcpCleanup?.(session);
    this.db.prepare('DELETE FROM agent_tokens WHERE session_id=?').run(session);
    this.db.prepare('DELETE FROM agent_mcp_grants WHERE session_id=?').run(session);
    this.onMcpSessionInvalidated?.(session);
  }

  revokeMcpGrants(id: string) {
    this.db.prepare('DELETE FROM mcp_notices WHERE connection_id = ?').run(id);
    this.db.prepare('DELETE FROM agent_mcp_grants WHERE connection_id = ?').run(id);
    this.db.prepare(`UPDATE session_mcp_requests SET status = 'declined', decided_at = datetime('now')
      WHERE connection_id = ? AND status = 'pending'`).run(id);
  }

  removeMcpConnection(id: string) {
    this.revokeMcpGrants(id);
    this.db.prepare(`UPDATE sessions SET mcp_connections_json = (
      SELECT json_group_array(value) FROM json_each(sessions.mcp_connections_json) WHERE value <> ?
    ) WHERE EXISTS (SELECT 1 FROM json_each(sessions.mcp_connections_json) WHERE value = ?)`).run(id, id);
  }

  listSessions(): SessionRecord[] {
    return this.db
      .prepare(
        `SELECT s.*,
          (SELECT a.provider FROM agent_runs a
           WHERE a.session_id = s.id AND a.role = 'orchestrator'
           ORDER BY a.updated_at DESC LIMIT 1) AS lead_provider,
          (SELECT a.model FROM agent_runs a
           WHERE a.session_id = s.id AND a.role = 'orchestrator'
           ORDER BY a.updated_at DESC LIMIT 1) AS lead_model,
          MAX(s.updated_at, COALESCE((SELECT MAX(a.updated_at) FROM agent_runs a WHERE a.session_id = s.id), s.updated_at)) AS last_active_at
         FROM sessions s
         ORDER BY last_active_at DESC`
      )
      .all() as unknown as SessionRecord[];
  }

  getSession(id: string): SessionRecord | undefined {
    return this.db
      .prepare(
        `SELECT s.*,
          (SELECT a.provider FROM agent_runs a
           WHERE a.session_id = s.id AND a.role = 'orchestrator'
           ORDER BY a.updated_at DESC LIMIT 1) AS lead_provider,
          (SELECT a.model FROM agent_runs a
           WHERE a.session_id = s.id AND a.role = 'orchestrator'
           ORDER BY a.updated_at DESC LIMIT 1) AS lead_model,
          MAX(s.updated_at, COALESCE((SELECT MAX(a.updated_at) FROM agent_runs a WHERE a.session_id = s.id), s.updated_at)) AS last_active_at
         FROM sessions s
         WHERE s.id = ?`
      )
      .get(id) as unknown as SessionRecord | undefined;
  }

  createSession(input: {
    id: string;
    title: string;
    description?: string;
    mcpConnections?: string[];
  } & ({
    workspaceMode?: 'project';
    projectId: string;
    projectDomain?: DomainName;
    worktreeEnabled: boolean;
    worktreeBranch: string | null;
    worktreePath: string | null;
  } | {
    workspaceMode: 'directory';
    machineId: string;
    machineTarget: string;
    projectDomain: DomainName;
    worktreePath: string;
    worktreeEnabled?: false;
    worktreeBranch?: null;
  })): SessionRecord {
    const directory = input.workspaceMode === 'directory';
    if (directory && (!input.machineId || !input.machineTarget || !input.projectDomain ||
        !path.isAbsolute(input.worktreePath) || input.worktreeEnabled || input.worktreeBranch)) {
      throw new Error('Invalid directory session');
    }
    const desc = (input.description || '').trim();
    const locked = desc.length > 0 ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, description, description_locked, project_id, project_domain, workspace_mode, machine_id, machine_target, mcp_connections_json, worktree_enabled, worktree_branch, worktree_path)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.id,
        input.title,
        desc,
        locked,
        directory ? `dir:${input.id}` : input.projectId,
        input.projectDomain ?? null,
        input.workspaceMode ?? 'project',
        directory ? input.machineId : null,
        directory ? input.machineTarget : null,
        JSON.stringify(input.mcpConnections ?? []),
        input.worktreeEnabled ? 1 : 0,
        directory ? null : input.worktreeBranch,
        input.worktreePath
      );
    return this.getSession(input.id)!;
  }

  updateSessionStatus(id: string, status: 'active' | 'archived', archivedAt?: string): SessionRecord | undefined {
    this.db
      .prepare(`UPDATE sessions SET status = ?, updated_at = datetime('now'),
        archived_at = CASE WHEN ? = 'archived' THEN COALESCE(archived_at, ?, datetime('now')) END
        WHERE id = ?`)
      .run(status, status, archivedAt ?? null, id);
    if (status === 'archived') this.revokeSessionMcps(id);
    return this.getSession(id);
  }

  updateSessionDescription(
    id: string,
    description: string,
    locked?: boolean
  ): SessionRecord | undefined {
    const trimmed = description.trim();
    if (typeof locked === 'boolean') {
      this.db
        .prepare(
          `UPDATE sessions SET description = ?, description_locked = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .run(trimmed, locked ? 1 : 0, id);
    } else {
      this.db
        .prepare(`UPDATE sessions SET description = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(trimmed, id);
    }
    return this.getSession(id);
  }

  deleteSession(id: string): boolean {
    this.onMcpCleanup?.(id);
    this.onMcpSessionInvalidated?.(id);
    this.deleteSessionHandoff(id);
    const info = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  upsertAgentRun(input: {
    id: string;
    sessionId: string;
    herdrId: string;
    parentAgentId: string | null;
    name: string;
    role: string;
    provider: ProviderId;
    model: string;
    effort?: string | null;
    status: AgentStatus;
    summary: string;
  }): AgentRunRecord {
    this.db
      .prepare(
        `INSERT INTO agent_runs (id, session_id, herdr_id, parent_agent_id, name, role, provider, model, effort, status, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           role = excluded.role,
           provider = excluded.provider,
           model = excluded.model,
           effort = COALESCE(excluded.effort, CASE
             WHEN agent_runs.provider = excluded.provider AND agent_runs.model = excluded.model THEN agent_runs.effort END),
           error_acked_at = CASE WHEN excluded.status = 'error' THEN agent_runs.error_acked_at END,
           status = excluded.status,
           summary = excluded.summary,
           -- Drives "last activity": re-syncs (e.g. opening a session) must not count. idle/done can
           -- flip between status sources, so only entering or leaving a busy or failed state does.
           updated_at = CASE
             WHEN agent_runs.status <> excluded.status
              AND (agent_runs.status IN ('working', 'blocked', 'error')
                OR excluded.status IN ('working', 'blocked', 'error'))
             THEN datetime('now') ELSE agent_runs.updated_at END`
      )
      .run(
        input.id,
        input.sessionId,
        input.herdrId,
        input.parentAgentId,
        input.name,
        input.role,
        input.provider,
        input.model,
        input.effort ?? null,
        input.status,
        input.summary
      );
    return this.db
      .prepare('SELECT * FROM agent_runs WHERE id = ?')
      .get(input.id) as unknown as AgentRunRecord;
  }

  setErrorAck(id: string, known: boolean): AgentRunRecord | undefined {
    return this.db.prepare(`
      UPDATE agent_runs SET error_acked_at = CASE WHEN ? THEN COALESCE(error_acked_at, datetime('now')) END
      WHERE id = ? AND status = 'error' RETURNING *
    `).get(Number(known), id) as unknown as AgentRunRecord | undefined;
  }

  addAgentEdge(edge: {
    id: string;
    sessionId: string;
    fromAgentId: string;
    toAgentId: string;
    edgeType: 'spawn' | 'message';
    label: string;
  }): AgentEdgeRecord {
    this.db
      .prepare(
        `INSERT INTO agent_edges (id, session_id, from_agent_id, to_agent_id, edge_type, label)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(edge.id, edge.sessionId, edge.fromAgentId, edge.toAgentId, edge.edgeType, edge.label);
    return this.db
      .prepare('SELECT * FROM agent_edges WHERE id = ?')
      .get(edge.id) as unknown as AgentEdgeRecord;
  }

  listSessionAgents(
    sessionId: string,
    options?: { includeParked?: boolean }
  ): { nodes: AgentRunRecord[]; edges: AgentEdgeRecord[] } {
    const includeParked = Boolean(options?.includeParked);
    const nodes = (
      includeParked
        ? this.db
            .prepare('SELECT * FROM agent_runs WHERE session_id = ? ORDER BY created_at ASC')
            .all(sessionId)
        : this.db
            .prepare(
              "SELECT * FROM agent_runs WHERE session_id = ? AND role != 'orchestrator-parked' ORDER BY created_at ASC"
            )
            .all(sessionId)
    ) as unknown as AgentRunRecord[];
    const edges = this.db
      .prepare('SELECT * FROM agent_edges WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as unknown as AgentEdgeRecord[];
    return { nodes, edges };
  }

  listAllActiveAgents(): AgentRunRecord[] {
    return this.db
      .prepare(
        `SELECT a.* FROM agent_runs a
         JOIN sessions s ON s.id = a.session_id
         WHERE a.role != 'orchestrator-parked' AND s.status != 'archived'
         ORDER BY a.updated_at DESC`
      )
      .all() as unknown as AgentRunRecord[];
  }

  updateAgentRole(id: string, role: string, summary?: string): AgentRunRecord | undefined {
    // The identity trigger revokes this run. Other agents share the session pool.
    if (summary !== undefined) {
      this.db
        .prepare("UPDATE agent_runs SET role = ?, summary = ?, updated_at = datetime('now') WHERE id = ?")
        .run(role, summary, id);
    } else {
      this.db
        .prepare("UPDATE agent_runs SET role = ?, updated_at = datetime('now') WHERE id = ?")
        .run(role, id);
    }
    const updated = this.db.prepare('SELECT * FROM agent_runs WHERE id = ?')
      .get(id) as unknown as AgentRunRecord | undefined;
    if (updated) this.stopUnusedMcpPool(updated.session_id);
    return updated;
  }

  findAgentByHerdrId(herdrId: string): AgentRunRecord | undefined {
    return this.db
      .prepare('SELECT * FROM agent_runs WHERE herdr_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(herdrId) as unknown as AgentRunRecord | undefined;
  }

  /** Context of a stopped lead, kept until a replacement lead has received it. */
  saveSessionHandoff(sessionId: string, prompt: string): void {
    this.db.prepare('INSERT OR REPLACE INTO session_handoffs (session_id, prompt) VALUES (?, ?)').run(sessionId, prompt);
  }

  getSessionHandoff(sessionId: string): string | undefined {
    const row = this.db.prepare('SELECT prompt FROM session_handoffs WHERE session_id = ?').get(sessionId);
    return row ? String(row.prompt) : undefined;
  }

  deleteSessionHandoff(sessionId: string): void {
    this.db.prepare('DELETE FROM session_handoffs WHERE session_id = ?').run(sessionId);
  }

  deleteAgentRun(id: string): void {
    const run = this.db.prepare('SELECT session_id FROM agent_runs WHERE id = ?').get(id);
    if (run) {
      this.onMcpCleanup?.(String(run.session_id), id);
    }
    this.db.prepare('DELETE FROM agent_edges WHERE from_agent_id = ? OR to_agent_id = ?').run(id, id);
    this.db.prepare('DELETE FROM agent_runs WHERE id = ?').run(id);
    if (run) this.stopUnusedMcpPool(String(run.session_id));
  }

  // ---- Vault Notes & Proposals ----
  listVaultNotes(): VaultNoteRecord[] {
    return this.db
      .prepare('SELECT * FROM vault_notes WHERE deleted_at IS NULL ORDER BY updated_at DESC')
      .all() as unknown as VaultNoteRecord[];
  }

  /** Includes soft-deleted rows. All mutations go through `VaultService`. */
  getVaultNote(id: string): VaultNoteRecord | undefined {
    return this.db
      .prepare('SELECT * FROM vault_notes WHERE id = ?')
      .get(id) as unknown as VaultNoteRecord | undefined;
  }

  recordNoteAccess(noteIds: string[], accessedAt = new Date().toISOString()): void {
    if (!noteIds.length) return;
    this.db.prepare(`
      UPDATE vault_notes SET hit_count = hit_count + 1, last_accessed_at = ?
      WHERE id IN (SELECT value FROM json_each(?))
    `).run(accessedAt, JSON.stringify(noteIds));
  }

  addMemoryCandidate(input: {
    domain: DomainName;
    project_id: string;
    session_id: string;
    memory_type: string;
    title: string;
    summary: string;
    paths_json: string;
    detail: string;
    created_at?: string;
  }): number {
    const result = this.db.prepare(`
      INSERT INTO vault_memory_candidates
        (domain, project_id, session_id, memory_type, title, summary, paths_json, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.domain, input.project_id, input.session_id, input.memory_type, input.title,
      input.summary, input.paths_json, input.detail, input.created_at ?? new Date().toISOString(),
    );
    return Number(result.lastInsertRowid);
  }

  countSessionMemoryCandidates(sessionId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS count FROM vault_memory_candidates WHERE session_id = ?',
    ).get(sessionId);
    return Number(row!.count);
  }

  listPendingMemoryCandidates(domain: DomainName, projectId: string, limit = 20): MemoryCandidateRecord[] {
    return this.db.prepare(`
      SELECT * FROM vault_memory_candidates
      WHERE domain = ? AND project_id = ? AND consumed_at IS NULL
      ORDER BY id ASC LIMIT ?
    `).all(domain, projectId, limit) as unknown as MemoryCandidateRecord[];
  }

  markMemoryCandidatesConsumed(ids: number[], consumedAt = new Date().toISOString()): void {
    if (!ids.length) return;
    this.db.prepare(`
      UPDATE vault_memory_candidates SET consumed_at = ?
      WHERE id IN (SELECT value FROM json_each(?)) AND consumed_at IS NULL
    `).run(consumedAt, JSON.stringify(ids));
  }

  upsertVaultNote(note: VaultNoteRecord): void {
    // Omitted columns retain existing values on updates and use SQLite defaults on insert.
    const columns = (Object.keys(note) as Array<keyof VaultNoteRecord>).filter((key) => note[key] !== undefined);
    const names = columns.map((key) => `"${key.replaceAll('"', '""')}"`);
    const updates = names.filter((name) => name !== '"id"').map((name) => `${name} = excluded.${name}`);
    this.db.prepare(
      `INSERT INTO vault_notes (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
       ON CONFLICT(id) DO UPDATE SET ${updates.join(', ')}`
    ).run(...columns.map((key) => note[key] ?? null));
  }

  replaceNoteSections(noteId: string, sections: ParsedSection[]): void {
    this.db.prepare('DELETE FROM vault_note_sections WHERE note_id = ?').run(noteId);
    if (!sections.length) return;
    const insert = this.db.prepare(
      `INSERT INTO vault_note_sections
       (note_id, ordinal, level, heading, parent_heading, heading_path, byte_start, byte_end, token_est)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of sections) {
      insert.run(noteId, s.ordinal, s.level, s.heading, s.parent_heading, s.heading_path, s.byte_start, s.byte_end, s.token_est);
    }
  }

  listNoteSections(noteId: string): ParsedSection[] {
    return this.db.prepare(
      `SELECT ordinal, level, heading, parent_heading, heading_path, byte_start, byte_end, token_est
       FROM vault_note_sections WHERE note_id = ? ORDER BY ordinal`
    ).all(noteId) as unknown as ParsedSection[];
  }

  upsertNoteFts(noteId: string, fields: { title: string; summary: string; headings: string; body: string }): void {
    this.deleteNoteFts(noteId);
    this.db.prepare('INSERT INTO vault_notes_fts (note_id, title, summary, headings, body) VALUES (?, ?, ?, ?, ?)')
      .run(noteId, fields.title, fields.summary, fields.headings, fields.body);
  }

  deleteNoteFts(noteId: string): void {
    this.db.prepare('DELETE FROM vault_notes_fts WHERE note_id = ?').run(noteId);
  }

  clearMemoryDerivedIndex(): void {
    this.db.exec('DELETE FROM vault_notes_fts; DELETE FROM vault_note_sections; DELETE FROM vault_note_embeddings;');
  }

  countNoteFts(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS count FROM vault_notes_fts').get()!.count);
  }

  listEmbeddableNoteIds(): string[] {
    return (this.db.prepare(
      `SELECT id FROM vault_notes WHERE deleted_at IS NULL AND memory_status = 'active' AND memory_type IS NOT NULL`
    ).all() as Array<{ id: string }>).map((row) => row.id);
  }

  getNoteEmbedding(noteId: string): NoteEmbedding | undefined {
    return this.db.prepare('SELECT * FROM vault_note_embeddings WHERE note_id = ?')
      .get(noteId) as unknown as NoteEmbedding | undefined;
  }

  upsertNoteEmbedding(row: NoteEmbedding): void {
    this.db.prepare(
      `INSERT INTO vault_note_embeddings (note_id, header_hash, model, dims, vector, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(note_id) DO UPDATE SET header_hash = excluded.header_hash, model = excluded.model,
         dims = excluded.dims, vector = excluded.vector, updated_at = excluded.updated_at`
    ).run(row.note_id, row.header_hash, row.model, row.dims, row.vector, row.updated_at);
  }

  listNoteEmbeddings(domain: VaultNoteRecord['domain'], projectId?: string): NoteEmbedding[] {
    return this.db.prepare(
      `SELECT e.* FROM vault_note_embeddings e JOIN vault_notes n ON n.id = e.note_id
       WHERE n.deleted_at IS NULL AND n.domain = ? AND (? IS NULL OR n.project_id = ?)`
    ).all(domain, projectId ?? null, projectId ?? null) as unknown as NoteEmbedding[];
  }

  // ---- Git-Backed Skills Cache & Usage State ----
  listSkills(): Array<SkillRecord & { description?: string; updated_at?: string | null; git_sha?: string | null; source_sha?: string | null }> {
    return this.db
      .prepare(
        `SELECT s.id, s.slug, s.name, s.description, s.version, s.source, s.role,
                s.domains_json, s.required_mcps_json, s.prompt_template, s.enabled,
                s.verified, s.review_score, s.review_notes,
                s.updated_at, s.git_sha, s.source_sha,
                CASE
                  WHEN u.slug IS NOT NULL THEN u.remote_runs + u.local_pending_runs
                  ELSE s.runs_count
                END AS runs_count,
                CASE
                  WHEN u.slug IS NOT NULL THEN u.remote_successes + u.local_pending_successes
                  ELSE s.success_count
                END AS success_count,
                CASE
                  WHEN u.slug IS NOT NULL THEN
                    CASE
                      WHEN u.remote_last_used_at IS NULL THEN u.local_last_used_at
                      WHEN u.local_last_used_at IS NULL THEN u.remote_last_used_at
                      WHEN u.local_last_used_at >= u.remote_last_used_at THEN u.local_last_used_at
                      ELSE u.remote_last_used_at
                    END
                  ELSE s.last_used_at
                END AS last_used_at
         FROM skills s
         LEFT JOIN skill_usage_state u ON u.slug = s.slug
         ORDER BY runs_count DESC, s.slug ASC`
      )
      .all() as unknown as Array<
        SkillRecord & { description?: string; updated_at?: string | null; git_sha?: string | null; source_sha?: string | null }
      >;
  }

  getSkillBySlug(
    slug: string
  ): (SkillRecord & { description?: string; updated_at?: string | null; git_sha?: string | null; source_sha?: string | null }) | undefined {
    return this.db
      .prepare(
        `SELECT s.id, s.slug, s.name, s.description, s.version, s.source, s.role,
                s.domains_json, s.required_mcps_json, s.prompt_template, s.enabled,
                s.verified, s.review_score, s.review_notes,
                s.updated_at, s.git_sha, s.source_sha,
                CASE
                  WHEN u.slug IS NOT NULL THEN u.remote_runs + u.local_pending_runs
                  ELSE s.runs_count
                END AS runs_count,
                CASE
                  WHEN u.slug IS NOT NULL THEN u.remote_successes + u.local_pending_successes
                  ELSE s.success_count
                END AS success_count,
                CASE
                  WHEN u.slug IS NOT NULL THEN
                    CASE
                      WHEN u.remote_last_used_at IS NULL THEN u.local_last_used_at
                      WHEN u.local_last_used_at IS NULL THEN u.remote_last_used_at
                      WHEN u.local_last_used_at >= u.remote_last_used_at THEN u.local_last_used_at
                      ELSE u.remote_last_used_at
                    END
                  ELSE s.last_used_at
                END AS last_used_at
         FROM skills s
         LEFT JOIN skill_usage_state u ON u.slug = s.slug
         WHERE s.slug = ?`
      )
      .get(slug) as unknown as
      | (SkillRecord & { description?: string; updated_at?: string | null; git_sha?: string | null; source_sha?: string | null })
      | undefined;
  }

  listRawLegacySkills(): Array<SkillRecord & { description?: string; updated_at?: string | null }> {
    return this.db
      .prepare('SELECT * FROM skills ORDER BY slug ASC')
      .all() as unknown as Array<SkillRecord & { description?: string; updated_at?: string | null }>;
  }

  replaceSkillsCache(skills: SkillCacheInput[]): void {
    this.db.exec('BEGIN;');
    try {
      this.db.exec('DELETE FROM skills;');
      const insert = this.db.prepare(
        `INSERT INTO skills (
           id, slug, name, description, version, source, role,
           domains_json, required_mcps_json, prompt_template,
           enabled, verified, review_score, review_notes,
           updated_at, git_sha, source_sha
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of skills) {
        insert.run(
          s.id,
          s.slug,
          s.name,
          s.description ?? '',
          s.version,
          s.source ?? 'git',
          s.role,
          JSON.stringify(s.domains),
          JSON.stringify(s.requiredMcps),
          s.promptTemplate,
          s.enabled === false ? 0 : 1,
          s.verified ? 1 : 0,
          s.reviewScore,
          s.reviewNotes,
          s.updatedAt ?? null,
          s.gitSha ?? null,
          s.sourceSha ?? s.gitSha ?? null
        );
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  deleteSkillCache(slug: string): boolean {
    const info = this.db.prepare('DELETE FROM skills WHERE slug = ?').run(slug);
    return Number(info.changes) > 0;
  }

  upsertSkill(input: SkillCacheInput): SkillRecord & {
    description?: string;
    updated_at?: string | null;
    git_sha?: string | null;
    source_sha?: string | null;
  } {
    this.db
      .prepare(
        `INSERT INTO skills (
           id, slug, name, description, version, source, role,
           domains_json, required_mcps_json, prompt_template,
           enabled, verified, review_score, review_notes,
           updated_at, git_sha, source_sha
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           version = excluded.version,
           source = excluded.source,
           role = excluded.role,
           domains_json = excluded.domains_json,
           required_mcps_json = excluded.required_mcps_json,
           prompt_template = excluded.prompt_template,
           enabled = excluded.enabled,
           verified = excluded.verified,
           review_score = excluded.review_score,
           review_notes = excluded.review_notes,
           updated_at = excluded.updated_at,
           git_sha = excluded.git_sha,
           source_sha = excluded.source_sha`
      )
      .run(
        input.id,
        input.slug,
        input.name,
        input.description ?? '',
        input.version,
        input.source ?? 'git',
        input.role,
        JSON.stringify(input.domains),
        JSON.stringify(input.requiredMcps),
        input.promptTemplate,
        input.enabled === false ? 0 : 1,
        input.verified ? 1 : 0,
        input.reviewScore,
        input.reviewNotes,
        input.updatedAt ?? null,
        input.gitSha ?? null,
        input.sourceSha ?? input.gitSha ?? null
      );
    return this.getSkillBySlug(input.slug)!;
  }

  recordSkillRun(slug: string, ok = true): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO skill_usage_state (
           slug, remote_runs, remote_successes, remote_last_used_at,
           local_pending_runs, local_pending_successes, local_last_used_at, oldest_pending_at
         )
         VALUES (?, 0, 0, NULL, 1, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           local_pending_runs = skill_usage_state.local_pending_runs + 1,
           local_pending_successes = skill_usage_state.local_pending_successes + ?,
           local_last_used_at = ?,
           oldest_pending_at = COALESCE(skill_usage_state.oldest_pending_at, ?)`
      )
      .run(slug, ok ? 1 : 0, nowIso, nowIso, ok ? 1 : 0, nowIso, nowIso);
  }

  getPendingSkillUsage(): SkillUsageStateRow[] {
    return this.db
      .prepare('SELECT * FROM skill_usage_state WHERE local_pending_runs > 0 ORDER BY slug ASC')
      .all() as unknown as SkillUsageStateRow[];
  }

  getPendingSkillUsageSummary(): {
    totalPendingRuns: number;
    totalPendingSuccesses: number;
    oldestPendingAt: string | null;
  } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(local_pending_runs), 0) AS totalPendingRuns,
                COALESCE(SUM(local_pending_successes), 0) AS totalPendingSuccesses,
                MIN(oldest_pending_at) AS oldestPendingAt
         FROM skill_usage_state
         WHERE local_pending_runs > 0`
      )
      .get() as unknown as {
      totalPendingRuns: number;
      totalPendingSuccesses: number;
      oldestPendingAt: string | null;
    };
    return {
      totalPendingRuns: Number(row?.totalPendingRuns ?? 0),
      totalPendingSuccesses: Number(row?.totalPendingSuccesses ?? 0),
      oldestPendingAt: row?.oldestPendingAt ?? null,
    };
  }

  commitPendingSkillUsage(
    deltas: Array<{
      slug: string;
      pendingRuns: number;
      pendingSuccesses: number;
      localLastUsedAt: string | null;
    }>
  ): void {
    if (deltas.length === 0) return;
    this.db.exec('BEGIN;');
    try {
      const stmt = this.db.prepare(
        `UPDATE skill_usage_state
         SET local_pending_runs = MAX(0, local_pending_runs - ?),
             local_pending_successes = MAX(0, local_pending_successes - ?),
             remote_runs = remote_runs + ?,
             remote_successes = remote_successes + ?,
             remote_last_used_at = CASE
               WHEN remote_last_used_at IS NULL THEN ?
               WHEN ? IS NULL THEN remote_last_used_at
               WHEN ? >= remote_last_used_at THEN ?
               ELSE remote_last_used_at
             END,
             oldest_pending_at = CASE
               WHEN MAX(0, local_pending_runs - ?) = 0 THEN NULL
               ELSE oldest_pending_at
             END
         WHERE slug = ?`
      );
      for (const d of deltas) {
        stmt.run(
          d.pendingRuns,
          d.pendingSuccesses,
          d.pendingRuns,
          d.pendingSuccesses,
          d.localLastUsedAt,
          d.localLastUsedAt,
          d.localLastUsedAt,
          d.localLastUsedAt,
          d.pendingRuns,
          d.slug
        );
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  syncRemoteSkillUsage(
    remoteUsage: Record<string, { runs: number; successes: number; lastUsedAt: string | null }>
  ): void {
    this.db.exec('BEGIN;');
    try {
      const upsert = this.db.prepare(
        `INSERT INTO skill_usage_state (
           slug, remote_runs, remote_successes, remote_last_used_at,
           local_pending_runs, local_pending_successes, local_last_used_at, oldest_pending_at
         )
         VALUES (?, ?, ?, ?, 0, 0, NULL, NULL)
         ON CONFLICT(slug) DO UPDATE SET
           remote_runs = excluded.remote_runs,
           remote_successes = excluded.remote_successes,
           remote_last_used_at = excluded.remote_last_used_at`
      );
      for (const [slug, stats] of Object.entries(remoteUsage)) {
        upsert.run(slug, stats.runs, stats.successes, stats.lastUsedAt);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  seedLegacyPendingUsage(slug: string, runs: number, successes: number, lastUsedAt: string | null): void {
    if (runs <= 0) return;
    const existing = this.db
      .prepare('SELECT * FROM skill_usage_state WHERE slug = ?')
      .get(slug) as unknown as SkillUsageStateRow | undefined;
    const remoteRuns = existing?.remote_runs ?? 0;
    const remoteSuccesses = existing?.remote_successes ?? 0;
    const deltaRuns = Math.max(0, runs - remoteRuns);
    const deltaSuccesses = Math.max(0, successes - remoteSuccesses);
    if (deltaRuns === 0 && deltaSuccesses === 0) return;
    const nowIso = lastUsedAt || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO skill_usage_state (
           slug, remote_runs, remote_successes, remote_last_used_at,
           local_pending_runs, local_pending_successes, local_last_used_at, oldest_pending_at
         )
         VALUES (?, 0, 0, NULL, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           local_pending_runs = MAX(skill_usage_state.local_pending_runs, ?),
           local_pending_successes = MAX(skill_usage_state.local_pending_successes, ?),
           local_last_used_at = COALESCE(skill_usage_state.local_last_used_at, ?),
           oldest_pending_at = COALESCE(skill_usage_state.oldest_pending_at, ?)`
      )
      .run(slug, deltaRuns, deltaSuccesses, nowIso, nowIso, deltaRuns, deltaSuccesses, nowIso, nowIso);
  }

  getSkillsSyncMeta(): SkillsSyncMetaRow {
    const row = this.db
      .prepare('SELECT * FROM skills_sync_meta WHERE singleton = 1')
      .get() as unknown as SkillsSyncMetaRow | undefined;
    if (row) return row;
    return {
      singleton: 1,
      state: 'idle',
      head_sha: null,
      ahead_count: 0,
      behind_count: 0,
      last_synced_at: null,
      last_metrics_flush_at: null,
      last_metrics_flush_date: null,
      last_error: null,
      conflict_json: null,
    };
  }

  saveSkillsSyncMeta(patch: Partial<Omit<SkillsSyncMetaRow, 'singleton'>>): SkillsSyncMetaRow {
    const current = this.getSkillsSyncMeta();
    const next: SkillsSyncMetaRow = {
      singleton: 1,
      state: patch.state !== undefined ? patch.state : current.state,
      head_sha: patch.head_sha !== undefined ? patch.head_sha : current.head_sha,
      ahead_count: patch.ahead_count !== undefined ? patch.ahead_count : current.ahead_count,
      behind_count: patch.behind_count !== undefined ? patch.behind_count : current.behind_count,
      last_synced_at: patch.last_synced_at !== undefined ? patch.last_synced_at : current.last_synced_at,
      last_metrics_flush_at:
        patch.last_metrics_flush_at !== undefined ? patch.last_metrics_flush_at : current.last_metrics_flush_at,
      last_metrics_flush_date:
        patch.last_metrics_flush_date !== undefined
          ? patch.last_metrics_flush_date
          : current.last_metrics_flush_date,
      last_error: patch.last_error !== undefined ? patch.last_error : current.last_error,
      conflict_json: patch.conflict_json !== undefined ? patch.conflict_json : current.conflict_json,
    };
    this.db
      .prepare(
        `INSERT INTO skills_sync_meta (
           singleton, state, head_sha, ahead_count, behind_count,
           last_synced_at, last_metrics_flush_at, last_metrics_flush_date,
           last_error, conflict_json
         )
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(singleton) DO UPDATE SET
           state = excluded.state,
           head_sha = excluded.head_sha,
           ahead_count = excluded.ahead_count,
           behind_count = excluded.behind_count,
           last_synced_at = excluded.last_synced_at,
           last_metrics_flush_at = excluded.last_metrics_flush_at,
           last_metrics_flush_date = excluded.last_metrics_flush_date,
           last_error = excluded.last_error,
           conflict_json = excluded.conflict_json`
      )
      .run(
        next.state,
        next.head_sha,
        next.ahead_count,
        next.behind_count,
        next.last_synced_at,
        next.last_metrics_flush_at,
        next.last_metrics_flush_date,
        next.last_error,
        next.conflict_json
      );
    return next;
  }

  private migrateLegacyResearchSessions(): void {
    const table = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'research_sessions'")
      .get() as { name?: string } | undefined;
    if (!table?.name) return;

    const rows = this.db
      .prepare('SELECT id, title, provider, model, archived, messages_json, created_at, updated_at FROM research_sessions')
      .all() as unknown as Array<{
        id: string;
        title: string;
        provider: string;
        model: string;
        archived: number;
        messages_json: string;
        created_at: string;
        updated_at: string;
      }>;
    if (rows.length === 0) return;

    const deleteLegacy = this.db.prepare('DELETE FROM research_sessions WHERE id = ?');
    const existsStmt = this.db.prepare('SELECT 1 FROM research_topics WHERE id = ?');
    const insertTopic = this.db.prepare(
      `INSERT INTO research_topics (
         id, title, query_prompt, provider, model, grounding_enabled, tracking_enabled,
         pinned, archived, tags_json, brief_markdown, sources_json, last_refreshed_at,
         unread_updates, automation_meta_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 1, 0, 0, ?, '[]', '', '[]', NULL, 0, '{}', ?, ?)`,
    );
    const insertMsg = this.db.prepare(
      `INSERT INTO research_messages (
         id, topic_id, run_id, role, content, attachments_json, citations_json,
         search_queries_json, provider, model, tokens_in, tokens_out, created_at
       ) VALUES (?, ?, NULL, ?, ?, ?, '[]', '[]', ?, ?, 0, 0, ?)`,
    );

    this.db.exec('BEGIN');
    try {
      for (const row of rows) {
        if (existsStmt.get(row.id)) {
          // Older migrations left the original session behind.
          deleteLegacy.run(row.id);
          continue;
        }
        const mappedProvider = row.provider === 'gemini-neon' || row.provider === 'gemini' ? 'gemini-api' : row.provider;
        const mappedModel = row.provider === 'gemini-neon' || row.provider === 'gemini' ? 'gemini-4-hydrogen' : row.model;
        let parsedMessages: Array<{ role?: string; text?: string; content?: string; attachments?: ChatAttachment[] }> = [];
        try {
          const parsed = JSON.parse(row.messages_json || '[]');
          if (Array.isArray(parsed)) parsedMessages = parsed;
        } catch {
          parsedMessages = [];
        }
        const firstUser = parsedMessages.find((m) => m?.role === 'user');
        const queryPrompt = String(firstUser?.text ?? firstUser?.content ?? row.title ?? '').trim();

        insertTopic.run(
          row.id,
          row.title || 'Migrated Research',
          queryPrompt,
          mappedProvider,
          mappedModel,
          row.archived ? 1 : 0,
          row.created_at,
          row.updated_at,
        );

        for (let i = 0; i < parsedMessages.length; i += 1) {
          const m = parsedMessages[i];
          if (!m) continue;
          const role = m.role === 'assistant' || m.role === 'system' ? m.role : 'user';
          const content = String(m.text ?? m.content ?? '');
          const attachments = Array.isArray(m.attachments) ? m.attachments : [];
          insertMsg.run(
            `rmsg-mig-${row.id}-${i}`,
            row.id,
            role,
            content,
            JSON.stringify(attachments),
            role === 'assistant' ? row.provider : null,
            role === 'assistant' ? row.model : null,
            row.created_at,
          );
        }
        deleteLegacy.run(row.id);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- Research Topics, Messages & Runs ----
  listResearchTopics(opts?: { q?: string; archived?: boolean; tracked?: boolean }): ResearchTopicSummary[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (typeof opts?.archived === 'boolean') {
      clauses.push('t.archived = ?');
      params.push(opts.archived ? 1 : 0);
    }
    if (typeof opts?.tracked === 'boolean') {
      clauses.push('t.tracking_enabled = ?');
      params.push(opts.tracked ? 1 : 0);
    }
    const q = opts?.q?.trim().toLowerCase();
    if (q) {
      const like = `%${q}%`;
      clauses.push('(LOWER(t.id) LIKE ? OR LOWER(t.title) LIKE ? OR LOWER(t.query_prompt) LIKE ? OR LOWER(t.tags_json) LIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.query_prompt, t.provider, t.model, t.model_slot,
                t.grounding_enabled, t.tracking_enabled, t.pinned, t.archived,
                t.tags_json, t.sources_json, t.last_refreshed_at, t.unread_updates,
                t.automation_meta_json, t.created_at, t.updated_at,
                (SELECT COUNT(*) FROM research_messages m WHERE m.topic_id = t.id) AS message_count
         FROM research_topics t
         ${where}
         ORDER BY t.pinned DESC, t.updated_at DESC`,
      )
      .all(...params) as unknown as Array<
        Omit<ResearchTopicRecord, 'brief_markdown'> & { message_count: number }
      >;

    return rows.map((r) => {
      let tags: string[] = [];
      let sourceCount = 0;
      let automationMeta: ResearchAutomationMeta = {};
      try {
        const parsed = JSON.parse(r.tags_json || '[]');
        if (Array.isArray(parsed)) tags = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        tags = [];
      }
      try {
        const parsed = JSON.parse(r.sources_json || '[]');
        if (Array.isArray(parsed)) sourceCount = parsed.length;
      } catch {
        sourceCount = 0;
      }
      try {
        const parsed = JSON.parse(r.automation_meta_json || '{}');
        if (parsed && typeof parsed === 'object') automationMeta = parsed as ResearchAutomationMeta;
      } catch {
        automationMeta = {};
      }
      return {
        id: r.id,
        title: r.title,
        query_prompt: r.query_prompt,
        provider: r.provider,
        model: r.model,
        model_slot: r.model_slot,
        grounding_enabled: r.grounding_enabled,
        tracking_enabled: r.tracking_enabled,
        pinned: r.pinned,
        archived: r.archived,
        tags,
        source_count: sourceCount,
        message_count: Number(r.message_count) || 0,
        last_refreshed_at: r.last_refreshed_at,
        unread_updates: r.unread_updates,
        automation_meta: automationMeta,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });
  }

  getResearchTopic(id: string): ResearchTopicRecord | null {
    const row = this.db
      .prepare('SELECT * FROM research_topics WHERE id = ?')
      .get(id) as unknown as ResearchTopicRecord | undefined;
    return row ?? null;
  }

  createResearchTopic(input: {
    id: string;
    title: string;
    queryPrompt?: string;
    provider: string;
    model: string;
    modelSlot?: ResearchModelSlot;
    groundingEnabled?: boolean;
    trackingEnabled?: boolean;
    pinned?: boolean;
    tags?: string[];
    briefMarkdown?: string;
    sources?: ResearchSourceRecord[];
    automationMeta?: ResearchAutomationMeta;
  }): ResearchTopicRecord {
    this.db
      .prepare(
        `INSERT INTO research_topics (
           id, title, query_prompt, provider, model, grounding_enabled, tracking_enabled,
           pinned, archived, tags_json, brief_markdown, sources_json, automation_meta_json, model_slot
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.title,
        input.queryPrompt ?? '',
        input.provider,
        input.model,
        input.groundingEnabled === false ? 0 : 1,
        input.trackingEnabled ? 1 : 0,
        input.pinned ? 1 : 0,
        JSON.stringify(input.tags ?? []),
        input.briefMarkdown ?? '',
        JSON.stringify(input.sources ?? []),
        JSON.stringify(input.automationMeta ?? {}),
        input.modelSlot ?? '',
      );
    return this.getResearchTopic(input.id)!;
  }

  updateResearchTopic(
    id: string,
    patch: {
      title?: string;
      queryPrompt?: string;
      provider?: string;
      model?: string;
      modelSlot?: ResearchModelSlot;
      groundingEnabled?: boolean;
      trackingEnabled?: boolean;
      pinned?: boolean;
      archived?: boolean;
      tags?: string[];
      briefMarkdown?: string;
      sources?: ResearchSourceRecord[];
      lastRefreshedAt?: string | null;
      unreadUpdates?: boolean;
      automationMeta?: ResearchAutomationMeta;
      touchUpdatedAt?: boolean;
    },
  ): ResearchTopicRecord | null {
    const existing = this.getResearchTopic(id);
    if (!existing) return null;

    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.title !== undefined) {
      sets.push('title = ?');
      params.push(patch.title);
    }
    if (patch.queryPrompt !== undefined) {
      sets.push('query_prompt = ?');
      params.push(patch.queryPrompt);
    }
    if (patch.provider !== undefined) {
      sets.push('provider = ?');
      params.push(patch.provider);
    }
    if (patch.model !== undefined) {
      sets.push('model = ?');
      params.push(patch.model);
    }
    if (patch.modelSlot !== undefined) {
      sets.push('model_slot = ?');
      params.push(patch.modelSlot);
    }
    if (patch.groundingEnabled !== undefined) {
      sets.push('grounding_enabled = ?');
      params.push(patch.groundingEnabled ? 1 : 0);
    }
    if (patch.trackingEnabled !== undefined) {
      sets.push('tracking_enabled = ?');
      params.push(patch.trackingEnabled ? 1 : 0);
    }
    if (patch.pinned !== undefined) {
      sets.push('pinned = ?');
      params.push(patch.pinned ? 1 : 0);
    }
    if (patch.archived !== undefined) {
      sets.push('archived = ?');
      params.push(patch.archived ? 1 : 0);
    }
    if (patch.tags !== undefined) {
      sets.push('tags_json = ?');
      params.push(JSON.stringify(patch.tags));
    }
    if (patch.briefMarkdown !== undefined) {
      sets.push('brief_markdown = ?');
      params.push(patch.briefMarkdown);
    }
    if (patch.sources !== undefined) {
      sets.push('sources_json = ?');
      params.push(JSON.stringify(patch.sources));
    }
    if (patch.lastRefreshedAt !== undefined) {
      sets.push('last_refreshed_at = ?');
      params.push(patch.lastRefreshedAt);
    }
    if (patch.unreadUpdates !== undefined) {
      sets.push('unread_updates = ?');
      params.push(patch.unreadUpdates ? 1 : 0);
    }
    if (patch.automationMeta !== undefined) {
      sets.push('automation_meta_json = ?');
      params.push(JSON.stringify(patch.automationMeta));
    }

    if (sets.length === 0 && !patch.touchUpdatedAt) return existing;
    if (patch.touchUpdatedAt !== false) {
      sets.push("updated_at = datetime('now')");
    }
    params.push(id);

    this.db.prepare(`UPDATE research_topics SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return this.getResearchTopic(id);
  }

  deleteResearchTopic(id: string): boolean {
    const info = this.db.prepare('DELETE FROM research_topics WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  listResearchMessages(topicId: string): ResearchMessageRecord[] {
    return this.db
      .prepare('SELECT * FROM research_messages WHERE topic_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(topicId) as unknown as ResearchMessageRecord[];
  }

  updateResearchMessageContent(topicId: string, messageId: string, content: string): boolean {
    const result = this.db
      .prepare('UPDATE research_messages SET content = ? WHERE topic_id = ? AND id = ?')
      .run(content, topicId, messageId);
    if (!result.changes) return false;
    this.db.prepare("UPDATE research_topics SET updated_at = datetime('now') WHERE id = ?").run(topicId);
    return true;
  }

  deleteResearchMessagesFrom(topicId: string, messageId: string): boolean {
    const result = this.db
      .prepare(
        `DELETE FROM research_messages
         WHERE topic_id = ? AND (created_at, rowid) >= (
           SELECT created_at, rowid FROM research_messages WHERE topic_id = ? AND id = ?
         )`,
      )
      .run(topicId, topicId, messageId);
    if (!result.changes) return false;
    this.db.prepare("UPDATE research_topics SET updated_at = datetime('now') WHERE id = ?").run(topicId);
    return true;
  }

  appendResearchMessage(msg: {
    id?: string;
    topicId: string;
    runId?: string | null;
    role: 'user' | 'assistant' | 'system';
    content: string;
    attachments?: ChatAttachment[];
    citations?: ResearchCitation[];
    searchQueries?: string[];
    provider?: string | null;
    model?: string | null;
    tokensIn?: number;
    tokensOut?: number;
  }): ResearchMessageRecord {
    const id = msg.id || `rmsg-${crypto.randomUUID().slice(0, 10)}`;
    this.db
      .prepare(
        `INSERT INTO research_messages (
           id, topic_id, run_id, role, content, attachments_json, citations_json,
           search_queries_json, provider, model, tokens_in, tokens_out
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        msg.topicId,
        msg.runId ?? null,
        msg.role,
        msg.content,
        JSON.stringify(msg.attachments ?? []),
        JSON.stringify(msg.citations ?? []),
        JSON.stringify(msg.searchQueries ?? []),
        msg.provider ?? null,
        msg.model ?? null,
        Math.max(0, Math.round(msg.tokensIn ?? 0)),
        Math.max(0, Math.round(msg.tokensOut ?? 0)),
      );
    this.db.prepare("UPDATE research_topics SET updated_at = datetime('now') WHERE id = ?").run(msg.topicId);
    return this.db
      .prepare('SELECT * FROM research_messages WHERE id = ?')
      .get(id) as unknown as ResearchMessageRecord;
  }

  listResearchRuns(topicId: string): ResearchRunRecord[] {
    return this.db
      .prepare('SELECT * FROM research_runs WHERE topic_id = ? ORDER BY started_at DESC, rowid DESC')
      .all(topicId) as unknown as ResearchRunRecord[];
  }

  createResearchRun(run: {
    id?: string;
    topicId: string;
    trigger: 'manual' | 'refresh' | 'automation';
    status?: 'running' | 'done' | 'no_changes' | 'error';
    provider: string;
    model: string;
    groundingUsed?: boolean;
    sinceAt?: string | null;
  }): ResearchRunRecord {
    const id = run.id || `rrun-${crypto.randomUUID().slice(0, 10)}`;
    this.db
      .prepare(
        `INSERT INTO research_runs (
           id, topic_id, trigger, status, provider, model, grounding_used, since_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        run.topicId,
        run.trigger,
        run.status ?? 'running',
        run.provider,
        run.model,
        run.groundingUsed ? 1 : 0,
        run.sinceAt ?? null,
      );
    return this.db
      .prepare('SELECT * FROM research_runs WHERE id = ?')
      .get(id) as unknown as ResearchRunRecord;
  }

  updateResearchRun(
    runId: string,
    patch: {
      status?: 'running' | 'done' | 'no_changes' | 'error';
      groundingUsed?: boolean;
      hasNewInfo?: boolean;
      deltaSummary?: string;
      briefSnapshot?: string;
      newSources?: ResearchSourceRecord[];
      tokensIn?: number;
      tokensOut?: number;
      durationMs?: number;
      error?: string | null;
      finishedAt?: string | null;
    },
  ): ResearchRunRecord | null {
    const existing = this.db
      .prepare('SELECT * FROM research_runs WHERE id = ?')
      .get(runId) as unknown as ResearchRunRecord | undefined;
    if (!existing) return null;

    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.status !== undefined) {
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (patch.groundingUsed !== undefined) {
      sets.push('grounding_used = ?');
      params.push(patch.groundingUsed ? 1 : 0);
    }
    if (patch.hasNewInfo !== undefined) {
      sets.push('has_new_info = ?');
      params.push(patch.hasNewInfo ? 1 : 0);
    }
    if (patch.deltaSummary !== undefined) {
      sets.push('delta_summary = ?');
      params.push(patch.deltaSummary);
    }
    if (patch.briefSnapshot !== undefined) {
      sets.push('brief_snapshot = ?');
      params.push(patch.briefSnapshot);
    }
    if (patch.newSources !== undefined) {
      sets.push('new_sources_json = ?');
      params.push(JSON.stringify(patch.newSources));
    }
    if (patch.tokensIn !== undefined) {
      sets.push('tokens_in = ?');
      params.push(Math.max(0, Math.round(patch.tokensIn)));
    }
    if (patch.tokensOut !== undefined) {
      sets.push('tokens_out = ?');
      params.push(Math.max(0, Math.round(patch.tokensOut)));
    }
    if (patch.durationMs !== undefined) {
      sets.push('duration_ms = ?');
      params.push(Math.max(0, Math.round(patch.durationMs)));
    }
    if (patch.error !== undefined) {
      sets.push('error = ?');
      params.push(patch.error);
    }
    if (patch.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      params.push(patch.finishedAt);
    }

    if (sets.length === 0) return existing;
    params.push(runId);

    this.db.prepare(`UPDATE research_runs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return (this.db.prepare('SELECT * FROM research_runs WHERE id = ?').get(runId) as unknown as ResearchRunRecord) ?? null;
  }

  // ---- Usage & Billing Telemetry ----
  listAgentRunsByProvider(provider: ProviderId): AgentRunRecord[] {
    return this.db
      .prepare('SELECT * FROM agent_runs WHERE provider = ? ORDER BY created_at')
      .all(provider) as unknown as AgentRunRecord[];
  }

  /** Inserts or refreshes usage that is read from a provider's own logs. `key` makes the import repeatable. */
  upsertLoggedUsage(rows: Array<{
    key: string;
    /** The agent run these tokens belong to; its own counters are set to match. */
    agentId?: string | null;
    sessionId: string | null;
    projectId?: string | null;
    role: string;
    provider: ProviderId;
    model: string;
    domain: DomainName;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    createdAt: string;
  }>): void {
    const find = this.db.prepare('SELECT id FROM usage_events WHERE herdr_id = ?');
    const update = this.db.prepare(
      'UPDATE usage_events SET session_id = ?, project_id = ?, role = ?, model = ?, domain = ?, input_tokens = ?, output_tokens = ?, duration_ms = ?, created_at = ? WHERE id = ?'
    );
    const insert = this.db.prepare(
      `INSERT INTO usage_events (session_id, project_id, herdr_id, role, provider, model, domain, input_tokens, output_tokens, cost_usd, duration_ms, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'exact', ?)`
    );
    const setAgent = this.db.prepare('UPDATE agent_runs SET tokens_in = ?, tokens_out = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        const herdrId = `log:${r.key}`;
        const existing = find.get(herdrId) as { id: number } | undefined;
        if (existing) {
          update.run(r.sessionId, r.projectId ?? null, r.role, r.model, r.domain, r.inputTokens, r.outputTokens, r.durationMs, r.createdAt, existing.id);
        } else {
          insert.run(r.sessionId, r.projectId ?? null, herdrId, r.role, r.provider, r.model, r.domain, r.inputTokens, r.outputTokens, r.durationMs, r.createdAt);
        }
        if (r.agentId) setAgent.run(r.inputTokens, r.outputTokens, r.agentId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  recordUsageEvent(input: {
    sessionId?: string | null;
    herdrId?: string | null;
    role?: string | null;
    provider: string;
    model: string;
    domain: DomainName;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    durationMs: number;
    source?: 'exact' | 'estimated';
  }): void {
    const inTok = Math.max(0, Math.round(input.inputTokens || 0));
    const outTok = Math.max(0, Math.round(input.outputTokens || 0));
    const cost = Math.max(0, Number(input.costUsd) || 0);
    const dur = Math.max(0, Math.round(input.durationMs || 0));
    this.db
      .prepare(
        `INSERT INTO usage_events (session_id, herdr_id, role, provider, model, domain, input_tokens, output_tokens, cost_usd, duration_ms, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.sessionId ?? null,
        input.herdrId ?? null,
        input.role ?? null,
        input.provider,
        input.model || 'default',
        input.domain || 'PERSONAL',
        inTok,
        outTok,
        cost,
        dur,
        input.source || 'estimated'
      );

    if (input.sessionId && input.herdrId) {
      this.db
        .prepare(
          `UPDATE agent_runs
           SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, updated_at = datetime('now')
           WHERE session_id = ? AND herdr_id = ?`
        )
        .run(inTok, outTok, input.sessionId, input.herdrId);
    }
  }

  getUsageReport(days: number, options?: { hubOnly?: boolean }): {
    totals: {
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      durationMs: number;
    };
    byProvider: Array<{
      provider: ProviderId;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      durationMs: number;
    }>;
    byDomain: Array<{
      domain: DomainName;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }>;
    daily: Array<{
      day: string;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }>;
    recent: UsageEventRecord[];
    byModel: UsageBreakdownRow[];
    byRole: UsageBreakdownRow[];
    bySession: UsageBreakdownRow[];
    byProviderFamily: UsageBreakdownRow[];
  } {
    const conditions: string[] = [];
    const params: string[] = [];
    if (Number.isFinite(days) && days > 0) {
      conditions.push("created_at >= datetime('now', ?)");
      params.push(`-${Math.floor(days)} days`);
    }
    if (options?.hubOnly) {
      conditions.push("session_id IS NOT NULL", "COALESCE(role, '') != 'external-cli'");
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const runAll = <T>(sql: string): T[] =>
      this.db.prepare(sql).all(...params) as unknown as T[];
    const runGet = <T>(sql: string): T =>
      this.db.prepare(sql).get(...params) as unknown as T;

    const totals = runGet<{
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      durationMs: number;
    }>(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(input_tokens), 0) AS inputTokens,
         COALESCE(SUM(output_tokens), 0) AS outputTokens,
         COALESCE(SUM(cost_usd), 0) AS costUsd,
         COALESCE(SUM(duration_ms), 0) AS durationMs
       FROM usage_events ${whereClause}`
    );

    const byProvider = runAll<{
      provider: ProviderId;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
      durationMs: number;
    }>(
      `SELECT
         provider,
         COUNT(*) AS requests,
         COALESCE(SUM(input_tokens), 0) AS inputTokens,
         COALESCE(SUM(output_tokens), 0) AS outputTokens,
         COALESCE(SUM(cost_usd), 0) AS costUsd,
         COALESCE(SUM(duration_ms), 0) AS durationMs
       FROM usage_events ${whereClause}
       GROUP BY provider
       ORDER BY (inputTokens + outputTokens) DESC`
    );

    const byDomain = runAll<{
      domain: DomainName;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }>(
      `SELECT
         domain,
         COUNT(*) AS requests,
         COALESCE(SUM(input_tokens), 0) AS inputTokens,
         COALESCE(SUM(output_tokens), 0) AS outputTokens,
         COALESCE(SUM(cost_usd), 0) AS costUsd
       FROM usage_events ${whereClause}
       GROUP BY domain
       ORDER BY (inputTokens + outputTokens) DESC`
    );

    const daily = runAll<{
      day: string;
      requests: number;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }>(
      `SELECT
         substr(created_at, 1, 10) AS day,
         COUNT(*) AS requests,
         COALESCE(SUM(input_tokens), 0) AS inputTokens,
         COALESCE(SUM(output_tokens), 0) AS outputTokens,
         COALESCE(SUM(cost_usd), 0) AS costUsd
       FROM usage_events ${whereClause}
       GROUP BY substr(created_at, 1, 10)
       ORDER BY day ASC`
    );

    const recent = runAll<UsageEventRecord>(
      `SELECT * FROM usage_events ${whereClause} ORDER BY id DESC LIMIT 25`
    );

    // Highest token use first. Rows without a recorded role/session still count, under a placeholder.
    const breakdown = (key: string, label: string, limit: number, join = '') =>
      runAll<UsageBreakdownRow>(
        `SELECT ${key} AS key, ${label} AS label,
           MIN(provider) AS provider,
           COUNT(*) AS requests,
           COALESCE(SUM(input_tokens), 0) AS inputTokens,
           COALESCE(SUM(output_tokens), 0) AS outputTokens
         FROM usage_events ${join} ${whereClause}
         GROUP BY ${key}
         ORDER BY (inputTokens + outputTokens) DESC
         LIMIT ${limit}`
      );
    const byModel = breakdown("provider || '/' || model", "model", 12);
    const byRole = breakdown("COALESCE(NULLIF(role, ''), 'unknown')", "COALESCE(NULLIF(role, ''), 'unknown')", 12);
    const sessionKey = "COALESCE(session_id, 'external:' || COALESCE(NULLIF(project_id, ''), 'other'))";
    const bySession = breakdown(sessionKey, sessionKey, 8);

    // Antigravity serves both Claude and Gemini models, so its tokens are split by model family.
    const familyKey = `CASE
      WHEN provider != 'gemini-neon' THEN provider
      WHEN model LIKE 'claude%' THEN 'gemini-neon/claude'
      WHEN model LIKE 'gemini%' THEN 'gemini-neon/gemini'
      ELSE 'gemini-neon/other' END`;
    const byProviderFamily = breakdown(familyKey, familyKey, 16);

    return { totals, byProvider, byDomain, daily, recent, byModel, byRole, bySession, byProviderFamily };
  }

  clearUsageEvents(): void {
    this.db.prepare('DELETE FROM usage_events').run();
  }
}
