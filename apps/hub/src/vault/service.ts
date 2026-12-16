/**
 * Owns every vault mutation. Markdown files are canonical for content; SQLite is the index,
 * history and session links. Everything here is synchronous (fs + node:sqlite), so two mutations
 * can never interleave inside the hub.
 */
import path from 'node:path';
import fs from 'node:fs';
import type { HubDatabase } from '../db.js';
import type { DomainName, NoteDomain, ProposalStatus, VaultNoteRecord } from '../types.js';
import {
  ARCHIVE_FOLDER,
  MAX_NOTE_BYTES,
  VaultFileStore,
  VAULT_DOMAINS,
  archivedPath,
  domainOfPath,
  folderOfPath,
  isArchivedPath,
  isDomain,
  looseDomain,
  numberedPath,
  restoredPath,
  safeSegment,
  sha256,
} from '../vaultfs.js';
import { aliasesOf, tagsOf, buildNote, normalizeBody, parseNote, patchFields, patchLocation, type ParsedNote } from './frontmatter.js';
import { markMigrated, migrateVaultLayout, needsMigration } from './migrate.js';
import { FileSettle } from './settle.js';
import { VaultWatcher } from './watcher.js';

/** 'couch' only labels revisions recorded by the retired CouchDB bridge. */
export type RevisionSource = 'autosave' | 'disk' | 'ui' | 'couch' | 'migration' | 'status';
export type LinkKind = 'created' | 'edited' | 'referenced';

export interface SessionInfo {
  id: string;
  domain: DomainName;
  projectId: string;
  archived?: boolean;
}

export type VaultEvent =
  | { type: 'folders'; domain: DomainName }
  | {
      type: 'updated';
      note: VaultNoteRecord;
      sessionIds: string[];
      source: RevisionSource | 'link';
      /** The note just left the archive, so it must not be announced as new. */
      restored?: boolean;
    }
  | { type: 'deleted'; id: string };

export interface NoteSummary {
  aliases: string[];
  headerError?: string;
  id: string;
  relPath: string;
  folder: string;
  title: string;
  /** An active session is linked, so there is someone to act on an approval. */
  hasSession: boolean;
  isProposal: boolean;
  domain: NoteDomain;
  status: ProposalStatus;
  version: number;
  autosaveStamp: string | null;
  textHash: string;
  author: string;
  updatedAt: string;
  conflict: boolean;
  statusWarning?: boolean;
  syncRunning?: boolean;
  archived: boolean;
}

export interface NoteDetail extends NoteSummary {
  markdown: string;
  tags: string[];
  projectId: string | null;
  sessionIds: string[];
}

export class VaultError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export class VaultConflictError extends VaultError {
  constructor(public readonly current: NoteDetail) {
    super(409, 'This note changed since you opened it.');
  }
}

export const VALID_STATUSES = new Set<ProposalStatus>([
  'draft',
  'review',
  'approved',
  'changes_requested',
  'rejected',
  'evergreen',
]);

const UI_AUTHOR = 'kaiserdrake';
const COALESCE_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
const KEEP_ALL_MS = 30 * DAY_MS;
const MAX_REVISIONS = 200;
const RECONCILE_MS = 60_000;
const TOO_LARGE = 'The note is larger than the 1 MiB limit';
const ID_RE = /^[A-Za-z0-9/_ .-]{1,200}$/;
const ARCHIVED = 'This note is archived; restore it first';

function validFolder(folder: string): boolean {
  const parts = folder.split('/');
  return parts[0] !== ARCHIVE_FOLDER && parts.every((p) => p && p.toLowerCase() !== 'assets' && p === safeSegment(p, ''));
}

function iso(ts: string | undefined, fallback: number): string {
  if (ts) {
    const ms = Date.parse(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return new Date(fallback).toISOString();
}

function parseTags(json: string): string[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function validStatus(value: unknown): ProposalStatus | null {
  return VALID_STATUSES.has(value as ProposalStatus) ? (value as ProposalStatus) : null;
}

function revisedStatus(note: VaultNoteRecord, bodyChanged: boolean, title: string): ProposalStatus {
  if (note.is_proposal && (
    (note.status === 'approved' && (bodyChanged || title !== note.title)) ||
    (note.status === 'changes_requested' && bodyChanged)
  )) return 'review';
  return note.status;
}

/** A link may never cross domains; unsorted notes are visible everywhere but WORK. */
export function domainsCompatible(note: NoteDomain, viewer: DomainName): boolean {
  return note === viewer || (note === 'UNASSIGNED' && viewer !== 'WORK');
}

interface IngestContext {
  rebuilding?: boolean;
  source?: 'disk' | 'migration';
  sessionId?: string;
  /** Notes found by the boot walk keep their own timestamps. */
  boot?: boolean;
  restoring?: boolean;
}

export interface VaultServiceOptions {
  vaultDir?: string;
  settleMs?: number;
  quietMs?: number;
  sessionInfo?: (sessionId: string) => SessionInfo | undefined;
  now?: () => number;
  log?: (message: string) => void;
}

export class VaultService {
  public readonly store: VaultFileStore;
  private readonly listeners = new Set<(e: VaultEvent) => void>();
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly settle: FileSettle;
  private readonly heartbeat = new Map<DomainName, number>();
  private bootContext?: IngestContext;
  private missingSince: number | null = null;
  private watcher: VaultWatcher | null = null;
  private timers: Array<ReturnType<typeof setInterval>> = [];

  constructor(
    private readonly db: HubDatabase,
    private readonly options: VaultServiceOptions = {}
  ) {
    this.store = new VaultFileStore(options.vaultDir);
    this.now = options.now ?? Date.now;
    this.settle = new FileSettle(this.store, this.now, options.settleMs ?? 2000);
    this.log = options.log ?? ((message) => console.log(message));
  }

  public subscribe(listener: (e: VaultEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: VaultEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private emitUpdated(id: string, source: RevisionSource | 'link', restored?: boolean): void {
    const note = this.row(id);
    if (note) this.emit({ type: 'updated', note, sessionIds: this.sessionIds(id), source, restored });
  }

  // ---- lifecycle ----

  /**
   * True when the index has notes but the vault shows neither its marker nor any of their files: an
   * unmounted disk or a wrong NIU_VAULT_DIR, which must not read as "everything was deleted".
   */
  private detached(): boolean {
    if (!needsMigration(this.store)) return false;
    const rows = this.db.db
      .prepare('SELECT rel_path FROM vault_notes WHERE rel_path IS NOT NULL AND deleted_at IS NULL')
      .all() as unknown as Array<{ rel_path: string }>;
    return rows.length > 0 && !rows.some((r) => this.store.exists(r.rel_path));
  }

  /** Migration, then a full reconcile, then DB-only rows are written to disk. */
  public init(): void {
    if (this.detached()) {
      this.log(`vault: ${this.store.getVaultDir()} is missing or not the vault; leaving the index untouched`);
      return;
    }
    const root = this.store.getVaultDir();
    fs.mkdirSync(root, { recursive: true });
    const migrating = needsMigration(this.store);
    migrateVaultLayout(this.store, (id) => this.row(id)?.domain, this.log);
    this.store.ensureStructure();
    this.bootContext = { source: migrating ? 'migration' : 'disk', boot: true };
    this.reconcile();
    if (migrating) markMigrated(this.store);
    this.prune();
  }

  public start(): void {
    if (this.watcher) return;
    this.watcher = new VaultWatcher(this.store, (rels, dirs) => this.ingestChanged(rels, dirs));
    this.watcher.start();
    const every = (ms: number, task: () => void) => {
      const timer = setInterval(() => this.guard(task), ms);
      timer.unref?.();
      this.timers.push(timer);
    };
    every(500, () => {
      for (const domain of this.heartbeat.keys()) {
        if (!this.running(domain)) {
          this.heartbeat.delete(domain);
          this.changedDomain(domain);
        }
      }
      if (this.settle.due() || (this.missingSince != null && this.now() >= this.missingSince + 2000)) {
        this.reconcile();
      }
      const due = this.db.db.prepare(
        'SELECT rel_path FROM vault_notes WHERE repair_at <= ? AND deleted_at IS NULL'
      ).all(this.now()) as { rel_path: string }[];
      for (const { rel_path } of due) {
        if (this.cancelStaleRepair(rel_path)) continue;
        this.guard(() => void this.ingest(rel_path));
      }
    });
    every(RECONCILE_MS, () => {
      this.watcher?.sync();
      this.reconcile();
    });
    every(DAY_MS, () => this.prune());
  }

  public stop(): void {
    this.watcher?.stop();
    this.watcher = null;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  private guard(task: () => void): void {
    try {
      task();
    } catch (err) {
      this.log(`vault: ${(err as Error).message}`);
    }
  }

  // ---- rows, links ----

  public row(id: string): VaultNoteRecord | undefined {
    return this.db.getVaultNote(id);
  }

  private rowByPath(rel: string): VaultNoteRecord | undefined {
    return this.db.db
      .prepare('SELECT * FROM vault_notes WHERE rel_path = ? ORDER BY deleted_at IS NOT NULL LIMIT 1')
      .get(rel) as unknown as VaultNoteRecord | undefined;
  }

  public sessionIds(noteId: string): string[] {
    return (
      this.db.db
        .prepare('SELECT session_id FROM vault_note_links WHERE note_id = ? ORDER BY created_at, session_id')
        .all(noteId) as unknown as Array<{ session_id: string }>
    ).map((r) => r.session_id);
  }

  /**
   * Sessions that wrote the note and can still act on it: existing, not archived and in a domain the note
   * is compatible with now (it may have moved since it was linked). The creator first, then newest.
   */
  public activeSessions(noteId: string): string[] {
    const rows = this.db.db
      .prepare(
        "SELECT session_id FROM vault_note_links WHERE note_id = ? AND kind != 'referenced' ORDER BY kind = 'created' DESC, created_at DESC"
      )
      .all(noteId) as unknown as Array<{ session_id: string }>;
    const note = this.row(noteId);
    return rows
      .map((r) => r.session_id)
      .filter((id) => {
        const info = this.options.sessionInfo?.(id);
        return note && info && !info.archived && domainsCompatible(note.domain, info.domain);
      });
  }

  /** Returns true when a new link was stored. */
  public link(noteId: string, sessionId: string, kind: LinkKind): boolean {
    const note = this.row(noteId);
    const session = this.options.sessionInfo?.(sessionId);
    if (!note || !session || !domainsCompatible(note.domain, session.domain)) return false;
    const added = this.db.db
      .prepare(
        'INSERT OR IGNORE INTO vault_note_links (note_id, session_id, kind, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(noteId, sessionId, kind, new Date(this.now()).toISOString());
    if (!note.project_id && session.projectId) {
      this.db.db.prepare('UPDATE vault_notes SET project_id = ? WHERE id = ?').run(session.projectId, noteId);
    }
    return Number(added.changes) > 0;
  }

  private linkFromFrontmatter(noteId: string, meta: Record<string, unknown>): boolean {
    const ids = [meta.session_id, ...(Array.isArray(meta.sessions) ? meta.sessions : [])];
    let added = false;
    for (const id of ids) {
      if (text(id)) added = this.link(noteId, text(id), 'created') || added;
    }
    return added;
  }

  // ---- revisions ----

  private addRevision(
    note: VaultNoteRecord,
    source: RevisionSource,
    author: string,
    sessionId?: string
  ): void {
    const now = this.now();
    const meta = JSON.stringify({
      conflict: Boolean(note.conflict),
      title: note.title,
      status: note.status,
      tags: parseTags(note.tags_json),
      domain: note.domain,
    });
    if (source === 'status') {
      // Same text at the same version: update its entry. "reviewed" keeps that text from being replaced.
      const same = this.db.db
        .prepare('SELECT id, version, autosave_stamp, markdown, meta_json FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC LIMIT 1')
        .get(note.id) as
        | { id: number; version: number; autosave_stamp: string | null; markdown: string; meta_json: string }
        | undefined;
      if (same && same.version === note.version && same.autosave_stamp === note.autosave_stamp && same.markdown === note.markdown) {
        const reviewed = source === 'status' || (JSON.parse(same.meta_json) as { reviewed?: boolean }).reviewed;
        this.db.db
          .prepare('UPDATE vault_note_revisions SET rel_path = ?, meta_json = ?, sha = ? WHERE id = ?')
          .run(note.rel_path, JSON.stringify({ ...JSON.parse(meta), reviewed }), note.disk_sha, same.id);
        return;
      }
    }
    if (note.autosave_stamp) {
      const result = this.db.db.prepare(
        `UPDATE vault_note_revisions SET rel_path = ?, meta_json = ?, markdown = ?, sha = ?,
          author = ?, created_at = ?, source = ?
         WHERE note_id = ? AND version = ? AND autosave_stamp = ?`
      ).run(note.rel_path, meta, note.markdown, note.disk_sha, author, new Date(now).toISOString(),
        source, note.id, note.version, note.autosave_stamp);
      if (result.changes) return;
    }
    const last = this.db.db
      .prepare('SELECT * FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC LIMIT 1')
      .get(note.id) as
      | { id: number; autosave_stamp: string | null; source: string; session_id: string | null; created_at: string; meta_json: string }
      | undefined;
    // An agent's stream of small edits collapses into one revision; approved text is never replaced.
    if (
      last &&
      source === 'disk' &&
      last.source === 'disk' && sessionId && !note.conflict && !JSON.parse(last.meta_json).conflict &&
      !last.autosave_stamp && !note.autosave_stamp &&
      last.session_id === (sessionId ?? null) &&
      now - Date.parse(last.created_at) < COALESCE_MS &&
      (JSON.parse(last.meta_json) as { status?: string }).status !== 'approved' &&
      !(JSON.parse(last.meta_json) as { reviewed?: boolean }).reviewed
    ) {
      this.db.db
        .prepare(
          `UPDATE vault_note_revisions SET version = ?, rel_path = ?, meta_json = ?, markdown = ?, sha = ?,
             author = ?, created_at = ? WHERE id = ?`
        )
        .run(note.version, note.rel_path, meta, note.markdown, note.disk_sha, author, new Date(now).toISOString(), last.id);
      return;
    }
    this.db.db
      .prepare(
        `INSERT INTO vault_note_revisions
           (note_id, version, autosave_stamp, rel_path, meta_json, markdown, sha, source, author, session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        note.id,
        note.version,
        note.autosave_stamp,
        note.rel_path,
        meta,
        note.markdown,
        note.disk_sha,
        source,
        author,
        sessionId ?? null,
        new Date(now).toISOString()
      );
  }

  public revisions(id: string): Array<{ version: number; autosaveStamp: string | null; source: string; author: string; createdAt: string }> {
    this.live(id);
    return this.db.db
      .prepare(
        `SELECT version, autosave_stamp AS autosaveStamp, source, author, created_at AS createdAt FROM vault_note_revisions
         WHERE note_id = ? AND (source != 'status' OR EXISTS (
           SELECT 1 FROM vault_note_revisions a WHERE a.note_id = vault_note_revisions.note_id
             AND a.version = vault_note_revisions.version AND a.autosave_stamp IS NOT NULL
         )) ORDER BY id DESC`
      )
      .all(id) as unknown as Array<{ version: number; autosaveStamp: string | null; source: string; author: string; createdAt: string }>;
  }

  public revision(id: string, version: number | string) {
    const key = /^(\d+)(?:\.(\d{6}))?$/.exec(String(version));
    if (!key) throw new VaultError(404, 'Revision not found');
    this.live(id);
    const found = this.db.db
      .prepare(
        'SELECT version, autosave_stamp AS autosaveStamp, markdown FROM vault_note_revisions WHERE note_id = ? AND version = ? AND autosave_stamp IS ? ORDER BY id DESC LIMIT 1'
      )
      .get(id, Number(key[1]), key[2] ?? null) as unknown as { version: number; autosaveStamp: string | null; markdown: string } | undefined;
    if (!found) throw new VaultError(404, 'Revision not found');
    return { ...found };
  }

  /** Everything for 30 days, then one per day, at most 200. Approved proposals keep all. */
  public prune(): void {
    const notes = this.db.db
      .prepare("SELECT id FROM vault_notes WHERE NOT (is_proposal = 1 AND status = 'approved')")
      .all() as unknown as Array<{ id: string }>;
    const select = this.db.db.prepare(
      'SELECT id, version, autosave_stamp, created_at FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC'
    );
    const remove = this.db.db.prepare('DELETE FROM vault_note_revisions WHERE id = ?');
    const cutoff = this.now() - KEEP_ALL_MS;
    for (const { id } of notes) {
      const days = new Set<string>();
      const bases = new Set<number>();
      let kept = 0;
      for (const rev of select.all(id) as unknown as Array<{
        id: number; version: number; autosave_stamp: string | null; created_at: string;
      }>) {
        const old = Date.parse(rev.created_at) < cutoff;
        const day = rev.created_at.slice(0, 10);
        // Keep the integer counterpart of a retained daily snapshot for compare/restore.
        const base = !rev.autosave_stamp && bases.delete(rev.version);
        const reserve = rev.autosave_stamp && !bases.has(rev.version) ? 1 : 0;
        if (!base && (kept + bases.size + reserve >= MAX_REVISIONS || (old && days.has(day)))) {
          remove.run(rev.id);
          continue;
        }
        if (rev.autosave_stamp) bases.add(rev.version);
        days.add(day);
        kept++;
      }
    }
  }

  private atomically(task: () => void): void {
    this.db.db.exec('BEGIN');
    try {
      task();
      this.db.db.exec('COMMIT');
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- disk ingest ----

  public reconcile(context: IngestContext = {}): void {
    const root = this.store.getVaultDir();
    if (!fs.existsSync(root) || this.detached()) return;
    const { files, dirs, truncated } = this.store.walk();
    if (!truncated) this.observeFolders(dirs);
    for (const rel of files) this.guard(() => void this.ingest(rel, this.bootContext ?? context));
    for (const rel of this.settle.pending) if (!this.store.exists(rel)) this.settle.forget(rel);
    if (this.bootContext && !this.settle.pending.size && !truncated) {
      this.bootContext = undefined;
      this.materialize();
    }
    if (truncated) {
      this.log('vault: walk incomplete (limit or unreadable folder); deletions skipped');
      return;
    }
    if (this.settle.pending.size) return;
    const returned = this.db.db.prepare(
      'SELECT id, domain, returned_path FROM vault_notes WHERE returned_path IS NOT NULL'
    ).all() as { id: string; domain: NoteDomain; returned_path: string }[];
    for (const row of returned) {
      if (!this.store.exists(row.returned_path)) {
        this.db.db.prepare('UPDATE vault_notes SET returned_path = NULL, returned_sha = NULL WHERE id = ?').run(row.id);
        this.changedDomain(row.domain);
      }
    }
    const present = new Set(files);
    const rows = this.db.db.prepare(
      'SELECT id, domain, rel_path, conflict, conflict_copy, delete_pending FROM vault_notes WHERE deleted_at IS NULL'
    ).all() as unknown as VaultNoteRecord[];
    const missing = rows.filter(n => n.rel_path && !present.has(n.rel_path) && !this.store.exists(n.rel_path));
    if (missing.length && (this.options.settleMs ?? 2000) > 0) {
      this.missingSince ??= this.now();
      if (this.now() < this.missingSince + 2000) return;
    }
    this.missingSince = null;
    for (const domain of new Set(rows.map(n => n.domain))) {
      const group = missing.filter(n => n.domain === domain && !this.protected(n));
      const pause = group.length > 5 || group.length * 5 > rows.filter(n => n.domain === domain).length;
      for (const note of group) {
        if (note.delete_pending) continue;
        if (!pause) this.softDelete(note.id);
        else {
          this.db.db.prepare('UPDATE vault_notes SET delete_pending = 1 WHERE id = ?').run(note.id);
          this.changedDomain(domain);
        }
      }
    }
  }

  private changedDomain(domain: NoteDomain) {
    for (const d of VAULT_DOMAINS) if (domainsCompatible(domain, d)) this.emit({ type: 'folders', domain: d });
  }

  private reported(rel: string) {
    return Boolean(this.db.db.prepare('SELECT 1 FROM vault_sync_conflicts WHERE rel_path = ?').get(rel));
  }

  private protected(note: VaultNoteRecord) {
    return Boolean(note.conflict || note.conflict_copy || this.db.db.prepare(
      'SELECT 1 FROM vault_sync_conflicts WHERE rel_path = ? OR note_id = ?'
    ).get(note.rel_path, note.id));
  }

  /** A queued header write must not outlive its note: a missing file, a pending
   * delete or a reported/flagged conflict means another device may have deleted
   * or forked it. Drops the queued repair and reports whether it did. */
  private cancelStaleRepair(rel: string): boolean {
    const note = this.rowByPath(rel);
    if (!note || note.repair_at == null) return false;
    if (this.store.exists(rel) && !note.delete_pending && !this.protected(note)) return false;
    this.db.db.prepare('UPDATE vault_notes SET repair_at = NULL WHERE id = ?').run(note.id);
    return true;
  }

  private running(domain: NoteDomain) {
    return isDomain(domain) && (this.heartbeat.get(domain) ?? -Infinity) > this.now() - 90_000;
  }

  /** The daemon adapter sends vault-relative paths. Silence never clears a conflict. */
  public reportLiveSync(domain: DomainName, running: boolean, conflicts: string[], resolved: string[] = []) {
    if (typeof running !== 'boolean' || !Array.isArray(conflicts) || !Array.isArray(resolved))
      throw new VaultError(400, 'Expected running, conflicts and optional resolved paths');
    for (const rel of [...conflicts, ...resolved]) {
      if (typeof rel !== 'string' || domainOfPath(rel) !== domain) throw new VaultError(400, 'Wrong vault domain');
      this.store.resolve(rel);
    }
    const notify = this.running(domain) !== running || conflicts.length || resolved.length;
    if (running) this.heartbeat.set(domain, this.now());
    else this.heartbeat.delete(domain);
    for (const rel of resolved) this.db.db.prepare('DELETE FROM vault_sync_conflicts WHERE rel_path = ?').run(rel);
    for (const rel of conflicts) {
      const note = this.rowByPath(rel);
      this.db.db.prepare('INSERT OR IGNORE INTO vault_sync_conflicts VALUES (?, ?)').run(rel, note?.id ?? null);
      if (note && note.domain === domain) {
        this.db.db.prepare(`UPDATE vault_notes SET delete_pending = NULL, deleted_at = NULL,
          returned_path = NULL, returned_sha = NULL WHERE id = ?`).run(note.id);
        this.emitUpdated(note.id, 'disk');
      }
    }
    if (notify) this.changedDomain(domain);
    return { running };
  }

  public confirmDeletes(domain: DomainName, ids: string[]) {
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string'))
      throw new VaultError(400, 'Expected pending note ids');
    if (this.detached() || !fs.existsSync(this.store.getVaultDir()) || this.store.walk().truncated) throw new VaultError(503, 'Vault unavailable');
    this.reconcile();
    const pending = [...new Set(ids)].map(id => this.live(id));
    for (const n of pending) {
      if (n.domain !== domain || !n.delete_pending || this.protected(n) || !n.rel_path ||
          this.store.exists(n.rel_path) || this.settle.pending.size)
        throw new VaultError(409, 'Pending deletes changed. Refresh the list');
    }
    for (const n of pending) this.softDelete(n.id);
    return { deleted: pending.length };
  }

  /** Handles a batch of changed paths (files or directories): additions first so moves keep their id. */
  public ingestChanged(rels: string[], dirs?: string[]): void {
    if (!fs.existsSync(this.store.getVaultDir()) || this.detached()) return;
    this.observeFolders(dirs ?? this.store.walk().dirs);
    const added = new Set<string>();
    let removed = false;
    for (const rel of rels) {
      if (rel.toLowerCase().endsWith('.md') && this.store.exists(rel)) {
        added.add(rel);
        continue;
      }
      for (const file of this.store.walk(rel).files) added.add(file);
      removed = true;
    }
    for (const rel of added) this.guard(() => void this.ingest(rel));
    if (removed) this.reconcile();
  }

  private softDelete(id: string): void {
    if (this.protected(this.live(id))) throw new VaultError(409, 'Resolve the conflict first');
    this.db.db
      .prepare('UPDATE vault_notes SET deleted_at = ?, delete_pending = NULL, repair_at = NULL WHERE id = ?')
      .run(new Date(this.now()).toISOString(), id);
    this.emit({ type: 'deleted', id });
  }

  private unusedId(preferred: string, rel: string): string {
    if (preferred && ID_RE.test(preferred) && !this.row(preferred)) return preferred;
    const base = rel.slice(0, -3).replace(/[^A-Za-z0-9/_ .-]/g, '-').slice(0, 190) || 'note';
    let id = base;
    for (let n = 2; this.row(id); n++) id = `${base}-${n}`;
    return id;
  }

  /** The row a file that is new at `rel` really belongs to (moved, restored or DB-only note). */
  private findMoved(metaId: string, sha: string, domain: NoteDomain): VaultNoteRecord | undefined {
    // History never crosses domains through a move, except out of "unsorted".
    const sameSide = (row: VaultNoteRecord) => row.domain === domain || row.domain === 'UNASSIGNED';
    const gone = (row: VaultNoteRecord) => !row.rel_path || !this.store.exists(row.rel_path);
    const byId = metaId ? this.row(metaId) : undefined;
    if (byId && gone(byId)) {
      if (!byId.rel_path ? looseDomain(byId.domain) !== 'WORK' || domain === 'WORK' : sameSide(byId)) return byId;
    }
    const bySha = this.db.db
      .prepare('SELECT * FROM vault_notes WHERE disk_sha = ? AND deleted_at IS NULL')
      .all(sha) as unknown as VaultNoteRecord[];
    return bySha.find((row) => sameSide(row) && gone(row));
  }

  private recordDecision(note: VaultNoteRecord, actor: string, source: RevisionSource) {
    this.db.db.prepare(`INSERT INTO vault_decisions
      (note_id, domain, version, body_hash, title, decision, actor, decided_at, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(note.id, note.domain, note.version, sha256(note.markdown),
      note.title, note.status, actor, new Date(this.now()).toISOString(), source);
  }

  private replayDecision(id: string, domain: NoteDomain, body: string, title: string): ProposalStatus {
    const last = this.db.db.prepare(
      'SELECT * FROM vault_decisions WHERE note_id = ? ORDER BY seq DESC LIMIT 1'
    ).get(id);
    if (!last || last.domain !== domain) return 'review';
    if (last.decision === 'approved' && last.title !== title) return 'review';
    if ((last.decision === 'approved' || last.decision === 'changes_requested') &&
        last.body_hash !== sha256(body)) return 'review';
    return validStatus(last.decision) ?? 'review';
  }

  /** Offline only. Never run the watcher, migration, pruning or file repairs here. */
  public rebuildIndex() {
    const { files, truncated } = this.store.walk();
    if (truncated || !fs.existsSync(this.store.getVaultDir())) throw Error('Incomplete vault scan');
    const indexer = new VaultService(this.db, { ...this.options, settleMs: 0 });
    this.atomically(() => {
      for (const row of this.db.listVaultNotes()) {
        if (!row.rel_path || row.delete_pending || row.repair_at || !files.includes(row.rel_path))
          throw Error('Resolve missing notes and pending repairs before rebuilding: ' + row.id);
        if (row.is_proposal && row.status === 'approved' &&
            !this.db.db.prepare('SELECT 1 FROM vault_decisions WHERE note_id=?').get(row.id))
          throw Error('Approved proposal needs decision migration: ' + row.id);
      }
      // Keep tombstones and pending returns. Their Markdown is no longer live.
      this.db.db.exec('DELETE FROM vault_notes WHERE deleted_at IS NULL');
      for (const rel of files) {
        const note = indexer.ingest(rel, { rebuilding: true });
        if (!note || note.header_error || note.rel_path !== rel) throw Error('Cannot rebuild ' + rel);
      }
    });
    return { indexed: files.length };
  }

  /** Brings the index in line with one file. Returns the row, or undefined if the file is not a note. */
  public ingest(rel: string, context: IngestContext = {}): VaultNoteRecord | undefined {
    if (!this.store.exists(rel) || !this.settle.ready(rel)) return undefined;
    const newlySettled = this.settle.consumeChange(rel);
    const file = this.store.read(rel);
    if (!this.settle.ready(rel)) return undefined;
    if (!file) {
      if (context.rebuilding) throw Error('Unreadable note: ' + rel);
      if (this.store.size(rel) > MAX_NOTE_BYTES) this.tooLarge(rel);
      return undefined;
    }
    const known = this.rowByPath(rel);
    const parsed = parseNote(file.raw);
    const domain = domainOfPath(rel);
    const metaId = text(parsed.meta.id);
    const identity = metaId ? this.db.db.prepare(
      'SELECT domain, rel_path, is_proposal FROM vault_identity WHERE note_id=?'
    ).get(metaId) as { domain: NoteDomain; rel_path: string | null; is_proposal: number } | undefined : undefined;
    const byHash = !known && !metaId && this.db.db.prepare(
      'SELECT domain, rel_path FROM vault_notes WHERE disk_sha=? AND deleted_at IS NULL'
    ).all(file.sha).find(row => typeof row.rel_path === 'string' && !this.store.exists(row.rel_path));
    const owner = identity ?? known ?? ((byHash || undefined) as { domain: NoteDomain; rel_path: string } | undefined);
    const target = owner ? owner.domain : looseDomain(parsed.meta.domain) === 'WORK' ? 'WORK' : domain;
    if (isDomain(target) && target !== domain) {
      if (context.rebuilding) throw Error('Resolve cross-domain move before rebuilding: ' + rel);
      const original = owner?.rel_path;
      const suffix = domain === 'UNASSIGNED' ? rel : rel.slice(domain.length + 1);
      const destination = original && domainOfPath(original) === target && !this.store.exists(original)
        ? original : this.freeSibling(target + '/' + suffix);
      if (this.store.read(rel)?.sha !== file.sha || !this.store.move(rel, destination)) return undefined;
      this.log(`vault: reverted cross-domain move ${rel} -> ${destination}`);
      this.settle.forget(rel);
      this.settle.accept(destination);
      this.ingest(destination, context);
      return undefined;
    }
    if (context.rebuilding && (parsed.error || known || (metaId && this.row(metaId))))
      throw Error('Invalid header, duplicate id or returned file: ' + rel);
    if (known?.delete_pending) {
      this.db.db.prepare('UPDATE vault_notes SET delete_pending = NULL WHERE id = ?').run(known.id);
      this.changedDomain(known.domain);
    }
    if (!known) {
      const collision = this.db.db.prepare(
        'SELECT rel_path FROM vault_notes WHERE rel_path = ? COLLATE NOCASE AND deleted_at IS NULL'
      ).get(rel) as { rel_path: string } | undefined;
      if (collision && this.store.exists(collision.rel_path)) {
        this.log(`vault: refusing case collision between ${rel} and ${collision.rel_path}`);
        return undefined;
      }
    }
    const namedCopy = /\.(?:sync-)?conflict-[^/]*\.md$/i.test(rel);
    const unchanged = known && !known.deleted_at && !known.header_error && known.disk_sha === file.sha;
    if (unchanged && known.repair_at != null && newlySettled && !context.boot) {
      this.db.db.prepare('UPDATE vault_notes SET repair_at = ? WHERE id = ?')
        .run(this.now() + (this.options.quietMs ?? 60_000), known.id);
      return this.row(known.id);
    }
    const repairing = unchanged && known.repair_at != null && known.repair_at <= this.now();
    if (unchanged && known.aliases_json && !repairing &&
        (known.conflict_copy || !namedCopy)) return known;

    if (parsed.error && known) {
      if (known.header_error === parsed.error) return undefined;
      this.db.db.prepare('UPDATE vault_notes SET header_error = ?, repair_at = NULL WHERE id = ?').run(parsed.error, known.id);
      this.log(`vault: ${rel}: ${parsed.error}`);
      if (!known.deleted_at) this.emitUpdated(known.id, 'disk');
      return undefined;
    }
    const { meta, body } = parsed;
    // Existing pre-schema rows already have a trusted disk hash. Populate the new
    // columns without migrating those files or creating revisions on startup.
    if (unchanged && !repairing && !known.aliases_json) {
      const aliases = aliasesOf(meta.aliases, known.title);
      this.db.db.prepare('UPDATE vault_notes SET aliases_json = ?, origin_session_id = ? WHERE id = ?')
        .run(JSON.stringify(aliases), text(meta.session_id) || null, known.id);
      return this.row(known.id);
    }

    // A different note now sits where one was deleted: its own id decides, not the path.
    const replaced = Boolean(known?.deleted_at && metaId && metaId !== known.id);
    const prior = (replaced ? undefined : known) ?? (namedCopy ? undefined : this.findMoved(metaId, file.sha, domain));
    if (prior?.deleted_at && !context.restoring) {
      if (prior.returned_sha !== file.sha || prior.returned_path !== rel) {
        this.db.db.prepare('UPDATE vault_notes SET returned_path = ?, returned_sha = ? WHERE id = ?')
          .run(rel, file.sha, prior.id);
        this.changedDomain(domain);
      }
      return undefined;
    }
    const source = context.source ?? 'disk';
    const duplicate = !prior && metaId && this.row(metaId);

    const oldPath = duplicate && duplicate.domain === domain && duplicate.rel_path &&
      this.db.db.prepare('SELECT 1 FROM vault_old_paths WHERE note_id = ? AND rel_path = ?').get(metaId, rel);
    if (oldPath && duplicate && duplicate.rel_path && !namedCopy && !this.reported(rel) &&
        (!text(meta.title) || text(meta.title) === duplicate.title) &&
        !this.protected(duplicate) && !parsed.error && duplicate.markdown === body &&
        this.store.read(duplicate.rel_path)?.sha === duplicate.disk_sha && this.store.read(rel)?.sha === file.sha) {
      this.store.trash(rel);
      return undefined;
    }
    const conflictCopy = Boolean(namedCopy || prior?.conflict_copy || oldPath);
    const stem = rel.split('/').pop()!.slice(0, -3);
    const folder = folderOfPath(rel);
    const archived = isArchivedPath(rel);
    const restored = Boolean(prior && !archived && isArchivedPath(prior.rel_path));
    const isProposal = conflictCopy ? false : prior ? Boolean(prior.is_proposal)
      : identity ? Boolean(identity.is_proposal) : typeof meta.is_proposal === 'boolean' ? meta.is_proposal : folder.split('/')[0] === 'Proposals';
    const title = text(meta.title).replace(/\s*\n\s*/g, ' ') || /^#\s+(.+)$/m.exec(body)?.[1].trim() || stem;
    const aliases = aliasesOf(meta.aliases, title);
    const aliasesJson = JSON.stringify(aliases);
    const tags = Object.hasOwn(meta, 'tags') ? tagsOf(meta.tags) : isProposal ? ['proposal'] : ['note'];
    const declared = validStatus(meta.status);
    const fileVersion = Number.isSafeInteger(meta.version) && Number(meta.version) > 0 ? Number(meta.version) : 1;
    if (isDomain(meta.domain) && meta.domain !== domain) {
      this.log(`vault: ${rel} declares domain ${meta.domain} but its path makes it ${domain}`);
    }

    // A DB-only row (created before files were canonical) is being matched with its file.
    const adopting = Boolean(prior && !prior.rel_path);
    const bodyChanged = Boolean(prior && prior.markdown.replace(/\r\n/g, '\n').trimEnd() !== body);
    const tagsJson = JSON.stringify(tags);
    const contentChanged = Boolean(prior && (bodyChanged || prior.title !== title || prior.tags_json !== tagsJson));

    // A decision requires trusted state, including when rebuilding an empty index.
    let status: ProposalStatus;
    if (conflictCopy) status = 'evergreen';
    else if (isProposal) {
      status = prior ? revisedStatus(prior, bodyChanged, title)
        : metaId && !duplicate ? this.replayDecision(metaId, domain, body, title) : 'review';
    } else {
      status = declared ?? 'evergreen';
      if (prior && adopting && prior.version > fileVersion) status = prior.status;
      if (status === 'approved' && !adopting) status = prior?.status ?? 'review';
    }

    const changed = !prior || contentChanged || status !== prior.status || Boolean(prior.is_proposal) !== isProposal;
    const moved = Boolean(prior && (prior.rel_path !== rel || prior.domain !== domain || prior.deleted_at));
    const version = !prior
      ? duplicate ? 1 : fileVersion
      : changed
        ? Math.max(prior.version, adopting ? fileVersion : 0) + 1
        : prior.version;
    const stamp = prior && !changed ? prior.autosave_stamp : null;
    const updatedAt = prior
      ? changed ? iso(undefined, context.boot ? file.mtimeMs : this.now()) : prior.updated_at
      : iso(text(meta.updated_at) || undefined, file.mtimeMs);
    const author = prior?.author ?? (text(meta.author) || 'agent');
    const id = prior?.id ?? this.unusedId(metaId, rel);
    // Before the origin column existed, only the session links were recorded.
    const sessionId = prior
      ? prior.origin_session_id ?? (prior.aliases_json == null ? this.sessionIds(id)[0] : null) ?? null
      : text(meta.session_id) || null;
    const session = sessionId ? this.options.sessionInfo?.(sessionId) : undefined;
    const projectId = prior ? prior.project_id : text(meta.project_id) ||
      (session && domainsCompatible(domain, session.domain) ? session.projectId : null) || null;
    let sha = file.sha;
    let fileStatus = declared;
    const stale = prior && !repairing && Number.isSafeInteger(meta.version) &&
      Number(meta.version) < (prior.written_version ?? prior.version);
    let written = prior ? prior.written_version ?? prior.version : fileVersion;
    let repairAt: number | null = null;
    const warning = Boolean(prior?.is_proposal && !repairing && !conflictCopy &&
      (declared !== prior.status || meta.is_proposal !== true));
    if (!parsed.error && !context.rebuilding) {
      let patched = patchFields(file.raw, {
        id, aliases, is_proposal: isProposal, domain: domain === 'UNASSIGNED' ? undefined : domain,
        folder: undefined, project_id: projectId ?? undefined, session_id: sessionId ?? undefined,
        ...(text(meta.title).includes('\n') ? { title } : {}),
        author, status, version, autosave_stamp: undefined, tags, updated_at: updatedAt,
      }, parsed);
      const urgent = declared === 'approved' && status !== declared;
      const quiet = this.options.quietMs ?? 60_000;
      if (Buffer.byteLength(patched) > MAX_NOTE_BYTES) {
        // A full-size body still belongs in the index even when its header cannot grow.
        patched = urgent ? patchFields(file.raw, { status }, parsed) : file.raw;
        this.log(`vault: header would exceed size limit for ${rel}`);
      }
      // An external edit that leaves the body alone only moves version/timestamp.
      // Writing that back races a remote delete, so wait for a substantive save.
      const metaOnly = patched !== file.raw && !urgent && !bodyChanged && source === 'disk' && !!prior &&
        patchFields(file.raw, {
          id, aliases, is_proposal: isProposal, domain: domain === 'UNASSIGNED' ? undefined : domain,
          folder: undefined, project_id: projectId ?? undefined, session_id: sessionId ?? undefined,
          ...(text(meta.title).includes('\n') ? { title } : {}),
          author, status, autosave_stamp: undefined, tags,
        }, parsed) === file.raw;
      if (metaOnly) {
        // Keep the written version and leave the file alone.
      } else if (patched !== file.raw && !repairing && quiet && !urgent) {
        repairAt = this.now() + quiet;
      } else {
        if (patched !== file.raw) {
          // Recheck right before the queued write: file, hash and remote-delete signals.
          if (repairing && prior && (this.store.read(rel)?.sha !== file.sha ||
              prior.delete_pending || this.protected(prior) || this.reported(rel))) {
            this.db.db.prepare('UPDATE vault_notes SET repair_at = NULL WHERE id = ?').run(prior.id);
            return undefined;
          }
          if (Buffer.byteLength(patched) > MAX_NOTE_BYTES || !this.store.write(rel, patched, sha)) return undefined;
          sha = sha256(patched);
          this.settle.accept(rel);
        }
        written = version;
        fileStatus = status;
      }
    }

    if (context.rebuilding && declared !== status) repairAt = this.now() + (this.options.quietMs ?? 60_000);
    let revisionSource = source as RevisionSource;
    const persist = () => {
      if (!context.rebuilding && this.reported(rel)) this.db.db.prepare(
        'UPDATE vault_sync_conflicts SET note_id = ? WHERE rel_path = ? AND note_id IS NULL'
      ).run(id, rel);
      if (prior && contentChanged && (adopting || !this.db.db.prepare(
        'SELECT 1 FROM vault_note_revisions WHERE note_id = ? AND version = ? AND autosave_stamp IS ? AND markdown = ?'
      ).get(id, prior.version, prior.autosave_stamp, prior.markdown))) {
        this.addRevision({ ...prior, rel_path: rel, disk_sha: null }, 'migration', prior.author);
      }
      this.upsert({
        id,
        folder,
        title,
        is_proposal: isProposal ? 1 : 0,
        domain,
        project_id: projectId,
        origin_session_id: sessionId,
        aliases_json: aliasesJson,
        header_error: parsed.error ?? null,
        author,
        status,
        version,
        autosave_stamp: stamp,
        tags_json: tagsJson,
        markdown: body,
        updated_at: updatedAt,
        rel_path: rel,
        disk_sha: sha,
        file_status: fileStatus,
        deleted_at: null,
        conflict: conflictCopy || stale ? 1 : prior?.conflict ?? 0,
        conflict_copy: Number(conflictCopy),
        written_version: written,
        repair_at: repairAt,
        status_warning: Number(warning && (repairAt !== null || declared === 'approved')),
        delete_pending: null,
        returned_path: null,
        returned_sha: null,
    });

    if (context.rebuilding) return;
    if (prior?.is_proposal && status !== prior.status) this.recordDecision(this.row(id)!, 'hub', source);
    revisionSource = adopting || source === 'migration' ? 'migration' : contentChanged || !prior ? source : 'status';
    if (changed || adopting) this.addRevision(this.row(id)!, revisionSource, author, context.sessionId);
    };
    if (context.rebuilding) {
      persist();
      return this.row(id);
    }
    this.atomically(persist);
    const linked = (!prior || adopting) && this.linkFromFrontmatter(id, meta);
    if (warning || stale || prior?.status_warning || changed || moved || adopting || linked ||
        prior?.aliases_json !== aliasesJson || prior?.header_error) this.emitUpdated(id, revisionSource, restored);
    return this.row(id);
  }

  /** The hub cannot index this text, so an approval of the old text must not stand. */
  private tooLarge(rel: string): void {
    const note = this.rowByPath(rel);
    this.log(`vault: ${rel} is over the 1 MiB limit and is not being read`);
    if (!note || note.deleted_at) return;
    const status = revisedStatus(note, true, note.title);
    if (note.is_proposal) this.store.patchLarge(rel, (raw) => patchFields(raw, { status, is_proposal: true }));
    if (status === note.status) return;
    this.atomically(() => {
      this.db.db
        .prepare(
          // Without a sha the file is read again in full once it is small enough.
          `UPDATE vault_notes SET status = 'review', file_status = 'review', version = version + 1, autosave_stamp = NULL,
             disk_sha = NULL, updated_at = ? WHERE id = ?`
        )
        .run(new Date(this.now()).toISOString(), note.id);
      this.recordDecision(this.row(note.id)!, 'hub', 'status');
      this.addRevision(this.row(note.id)!, 'status', 'hub');
    });
    this.emitUpdated(note.id, 'status');
  }

  private upsert(note: VaultNoteRecord): void {
    const columns = Object.keys(note) as Array<keyof VaultNoteRecord>;
    this.db.db
      .prepare(
        `INSERT INTO vault_notes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
         ON CONFLICT(id) DO UPDATE SET ${columns.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`
      )
      .run(...columns.map((c) => note[c] ?? null));
  }

  /** DB rows that never had a file are written out. */
  private materialize(): void {
    const rows = this.db.db
      .prepare('SELECT * FROM vault_notes WHERE rel_path IS NULL AND deleted_at IS NULL')
      .all() as unknown as VaultNoteRecord[];
    for (const row of rows) {
      this.guard(() => {
        const named = looseDomain(row.domain);
        const domain: NoteDomain = named === null ? 'UNASSIGNED' : (named ?? 'PERSONAL');
        const rel =
          domain === 'UNASSIGNED'
            ? this.freeSibling(`Unsorted/${safeSegment(row.id, 'note')}.md`)
            : this.unusedPath(domain, row.folder, row.id);
        const content = this.compose({ ...row, domain, updated_at: iso(row.updated_at, this.now()) });
        if (!this.store.write(rel, content, null)) return;
        const sha = sha256(content);
        this.upsert({
          ...row,
          aliases_json: JSON.stringify([row.title]),
          domain,
          folder: folderOfPath(rel),
          rel_path: rel,
          disk_sha: sha,
          file_status: row.status,
          updated_at: iso(row.updated_at, this.now()),
        });
        this.addRevision(this.row(row.id)!, 'migration', row.author);
        this.emitUpdated(row.id, 'migration');
      });
    }
  }

  private unusedPath(domain: DomainName, folder: string, name: string): string {
    const dirs = folder.split('/').map((part) => safeSegment(part, '')).filter(Boolean);
    const dir = [domain, ...(dirs.length ? dirs : ['Notes'])].join('/');
    const base = safeSegment(name, 'note');
    this.rejectCaseCollision(`${dir}/${base}.md`);
    let rel = `${dir}/${base}.md`;
    for (let n = 2; this.rowByPath(rel) || fs.existsSync(this.store.resolve(rel)); n++) rel = `${dir}/${base}-${n}.md`;
    return rel;
  }

  private rejectCaseCollision(rel: string): void {
    const abs = this.store.resolve(rel);
    const name = path.basename(abs);
    if (fs.existsSync(path.dirname(abs)) && fs.readdirSync(path.dirname(abs))
      .some(other => other !== name && other.toLowerCase() === name.toLowerCase())) {
      throw new VaultError(409, 'A file already exists with different capitalization');
    }
  }

  private freeSibling(rel: string): string {
    this.rejectCaseCollision(rel);
    const stem = rel.slice(0, -3);
    let candidate = rel;
    for (let n = 2; this.rowByPath(candidate) || fs.existsSync(this.store.resolve(candidate)); n++) {
      candidate = `${stem}-${n}.md`;
    }
    return candidate;
  }

  private compose(note: VaultNoteRecord, previous?: ParsedNote): string {
    const keepTitle = !previous || previous.entries.has('title');
    return buildNote(
      [
        ['id', note.id],
        ['title', keepTitle ? note.title : undefined],
        ['aliases', aliasesOf(parseTags(note.aliases_json ?? '[]'), note.title)],
        ['folder', undefined],
        ['is_proposal', Boolean(note.is_proposal)],
        ['domain', note.domain === 'UNASSIGNED' ? undefined : note.domain],
        ['project_id', note.project_id ?? undefined],
        ['session_id', note.origin_session_id ?? undefined],
        ['author', note.author],
        ['status', note.status],
        ['version', note.version],
        ['autosave_stamp', undefined],
        ['tags', parseTags(note.tags_json)],
        ['updated_at', note.updated_at],
      ],
      note.markdown,
      previous
    );
  }

  /** Writes `next` over the note's file and records it. Throws a conflict if the file moved on. */
  private commit(next: VaultNoteRecord, source: RevisionSource, author: string): VaultNoteRecord {
    if (this.detached()) throw new VaultError(503, 'The vault folder is not available');
    let rel = next.rel_path!;
    const holder = this.rowByPath(rel);
    // A deleted note is recreated beside, never over, the note that has since taken its path.
    if (holder && holder.id !== next.id && !holder.deleted_at) {
      rel = this.freeSibling(rel);
      next = { ...next, rel_path: rel };
    }
    const file = this.store.read(rel);
    if (!file && this.store.size(rel) > MAX_NOTE_BYTES) {
      throw new VaultError(413, 'The file on disk is over the 1 MiB limit; shrink it outside the hub');
    }
    // The file may have changed after current() checked the client's base.
    if (source === 'autosave' && !file) throw new VaultError(404, 'Note not found');
    if (next.deleted_at && next.returned_path) throw new VaultError(409, 'Choose whether to restore the returned file');
    if (file && next.deleted_at) throw new VaultError(409, 'A file has returned at this path');
    if (file && next.disk_sha && file.sha !== next.disk_sha && !next.deleted_at) {
      this.ingest(rel);
      throw new VaultConflictError(this.detail(next.id));
    }
    const previous = file ? parseNote(file.raw) : undefined;
    if (next.origin_session_id === undefined) next = { ...next, origin_session_id: this.row(next.id)?.origin_session_id ?? null };
    if (previous?.error) throw new VaultError(409, previous.error);
    const aliases = aliasesOf(previous?.meta.aliases ?? parseTags(next.aliases_json ?? '[]'), next.title);
    next = { ...next, aliases_json: JSON.stringify(aliases), header_error: null };
    const content = this.compose(next, previous);
    if (Buffer.byteLength(content) > MAX_NOTE_BYTES) throw new VaultError(413, TOO_LARGE);
    if (!this.store.write(rel, content, file?.sha ?? null)) {
      this.ingest(rel);
      throw new VaultConflictError(this.detail(next.id));
    }
    this.atomically(() => {
      this.settle.accept(rel);
      const before = this.row(next.id);
      if (next.is_proposal && before && before.status !== next.status)
        this.recordDecision(next, source === 'status' ? author : 'hub', source);
      this.upsert({ ...next, written_version: next.version, repair_at: null, delete_pending: null,
        returned_path: null, returned_sha: null, status_warning: null, disk_sha: sha256(content), file_status: next.status, deleted_at: null });
      this.addRevision(this.row(next.id)!, source, author);
    });
    const note = this.row(next.id)!;
    this.emitUpdated(note.id, source);
    return this.row(note.id)!;
  }

  // ---- reads ----

  private live(id: string): VaultNoteRecord {
    const note = this.row(id);
    if (!note || note.deleted_at) throw new VaultError(404, 'Note not found');
    return note;
  }

  private summary(note: VaultNoteRecord): NoteSummary {
    return {
      id: note.id,
      relPath: note.rel_path ?? '',
      aliases: aliasesOf(parseTags(note.aliases_json ?? '[]'), note.title),
      ...(note.header_error ? { headerError: note.header_error } : {}),
      folder: note.folder,
      title: note.title,
      hasSession: this.activeSessions(note.id).length > 0,
      isProposal: Boolean(note.is_proposal),
      domain: note.domain,
      status: note.status,
      version: note.version,
      autosaveStamp: note.autosave_stamp,
      textHash: sha256(note.markdown),
      author: note.author,
      updatedAt: iso(note.updated_at, this.now()),
      conflict: this.protected(note),
      syncRunning: this.running(note.domain),
      ...(note.status_warning ? { statusWarning: true } : {}),
      archived: isArchivedPath(note.rel_path),
    };
  }

  public detail(id: string): NoteDetail {
    const note = this.live(id);
    return {
      ...this.summary(note),
      markdown: note.markdown,
      tags: parseTags(note.tags_json),
      projectId: note.project_id,
      sessionIds: this.sessionIds(id),
    };
  }

  private visible(domain: DomainName): VaultNoteRecord[] {
    return this.db.listVaultNotes().filter((n) => domainsCompatible(n.domain, domain));
  }

  public tree(domain: DomainName, sessionId?: string) {
    const session = sessionId ? this.options.sessionInfo?.(sessionId) : undefined;
    if (sessionId && session?.domain !== domain) throw new VaultError(403, 'Session domain mismatch');
    const linked = new Set(
      sessionId
        ? (
            this.db.db
              .prepare('SELECT note_id FROM vault_note_links WHERE session_id = ?')
              .all(sessionId) as unknown as Array<{ note_id: string }>
          ).map((r) => r.note_id)
        : []
    );
    const visible = this.visible(domain);
    const pending = new Set(visible.filter(n => n.delete_pending && n.domain === domain).map(n => n.id));
    const scoped = visible.map((note) => {
      const inSession = linked.has(note.id) && (!session || session.domain === domain);
      const inProject = inSession || (session?.domain === domain && note.project_id === session.projectId);
      return { ...this.summary(note), inSession, inProject };
    });
    this.folderPath(domain);
    const folders = this.listFolders(domain, this.store.walk(domain).dirs);
    return {
      syncRunning: this.running(domain),
      pendingDeletes: scoped.filter(n => pending.has(n.id) && !n.conflict),
      deleted: (this.db.db.prepare(
        'SELECT * FROM vault_notes WHERE domain = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC'
      ).all(domain) as unknown as VaultNoteRecord[]).map(n => {
        // Same membership rules as live notes, so Trash can follow the scope and type filters.
        const inSession = linked.has(n.id);
        const inProject = inSession || (session?.domain === domain && n.project_id === session.projectId);
        return {
          id: n.id, title: n.title, relPath: n.returned_path ?? n.rel_path, cameBack: Boolean(n.returned_path), deletedAt: n.deleted_at,
          projectId: n.project_id ?? null, inSession, inProject, isProposal: Boolean(n.is_proposal), status: n.status,
        };
      }),
      notes: scoped.filter((n) => !n.archived),
      archived: scoped.filter((n) => n.archived),
      folders,
    };
  }

  public search(domain: DomainName, query: string, includeArchived = false): string[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return this.visible(domain)
      .filter((n) => includeArchived || !isArchivedPath(n.rel_path))
      .filter((n) => n.title.toLowerCase().includes(q) || n.markdown.toLowerCase().includes(q)
        || parseTags(n.aliases_json ?? '[]').some(alias => alias.toLowerCase().includes(q)))
      .map((n) => n.id);
  }

  public searchLines(
    domain: DomainName,
    query: string,
    includeArchived = false
  ): Array<{ id: string; line: number; snippet: string }> {
    const rawTerms = query.trim().split(/\s+/).filter(Boolean);
    if (rawTerms.length === 0) return [];
    const terms = rawTerms.map((raw) => {
      const sensitive = /[A-Z]/.test(raw);
      return { needle: sensitive ? raw : raw.toLowerCase(), sensitive };
    });
    const matchesTerm = (text: string, lower: string, term: { needle: string; sensitive: boolean }) =>
      term.sensitive ? text.includes(term.needle) : lower.includes(term.needle);

    const MAX_NOTES = 30;
    const MAX_LINES_PER_NOTE = 3;
    const MAX_SNIPPET = 140;

    const makeSnippet = (rawLine: string): string => {
      const trimmed = rawLine.trim();
      if (trimmed.length <= MAX_SNIPPET) return trimmed;
      const lower = trimmed.toLowerCase();
      let firstIdx = -1;
      for (const t of terms) {
        const idx = t.sensitive ? trimmed.indexOf(t.needle) : lower.indexOf(t.needle);
        if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) firstIdx = idx;
      }
      if (firstIdx === -1 || firstIdx < MAX_SNIPPET - 40) {
        return `${trimmed.slice(0, MAX_SNIPPET - 1).trimEnd()}…`;
      }
      const start = Math.max(0, firstIdx - 40);
      const end = Math.min(trimmed.length, start + MAX_SNIPPET - 2);
      const prefix = start > 0 ? '…' : '';
      const suffix = end < trimmed.length ? '…' : '';
      return `${prefix}${trimmed.slice(start, end).trim()}${suffix}`;
    };

    const candidates = this.visible(domain)
      .filter((n) => includeArchived || !isArchivedPath(n.rel_path))
      .sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0));

    const hits: Array<{ id: string; line: number; snippet: string }> = [];
    let matchedNotes = 0;

    for (const note of candidates) {
      if (matchedNotes >= MAX_NOTES) break;
      const body = note.markdown;
      const bodyLower = body.toLowerCase();
      if (!terms.every((t) => matchesTerm(body, bodyLower, t))) continue;

      const lines = body.split(/\r?\n/);
      const allTermLines: number[] = [];
      const anyTermLines: number[] = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        const lower = line.toLowerCase();
        let count = 0;
        for (const t of terms) {
          if (matchesTerm(line, lower, t)) count++;
        }
        if (count === terms.length) {
          allTermLines.push(i);
          if (allTermLines.length >= MAX_LINES_PER_NOTE) break;
        } else if (count > 0 && anyTermLines.length < MAX_LINES_PER_NOTE) {
          anyTermLines.push(i);
        }
      }

      const chosen = allTermLines.slice(0, MAX_LINES_PER_NOTE);
      for (const idx of anyTermLines) {
        if (chosen.length >= MAX_LINES_PER_NOTE) break;
        if (!chosen.includes(idx)) chosen.push(idx);
      }
      chosen.sort((a, b) => a - b);

      if (chosen.length > 0) {
        matchedNotes++;
        for (const idx of chosen) {
          hits.push({ id: note.id, line: idx + 1, snippet: makeSnippet(lines[idx]) });
        }
      }
    }

    return hits;
  }

  // ---- hub-side writes ----

  public create(input: {
    title: string;
    folder: string;
    domain: DomainName;
    isProposal: boolean;
    sessionId?: string;
    projectId?: string;
    id?: string;
    markdown?: string;
    status?: ProposalStatus;
    tags?: string[];
  }): VaultNoteRecord {
    const title = input.title.trim().replace(/\s*\n\s*/g, ' ');
    if (!title) throw new VaultError(400, 'title is required');
    if (!isDomain(input.domain)) throw new VaultError(400, 'Unknown domain');
    const folder = input.folder || (input.isProposal ? 'Proposals' : 'Notes');
    this.folderPath(input.domain, folder);
    const session = input.sessionId ? this.options.sessionInfo?.(input.sessionId) : undefined;
    if (session && session.domain !== input.domain) {
      throw new VaultError(400, 'The session belongs to another domain');
    }
    const slug =
      input.id ||
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) ||
      'note';
    const rel = this.unusedPath(input.domain, folder, slug);
    const stem = rel.split('/').pop()!.slice(0, -3);
    const id = this.unusedId(stem, rel);
    const draft: VaultNoteRecord = {
      id,
      folder,
      title,
      is_proposal: input.isProposal ? 1 : 0,
      domain: input.domain,
      project_id: input.projectId || session?.projectId || null,
      origin_session_id: input.sessionId || null,
      author: UI_AUTHOR,
      status: input.isProposal ? 'review' : input.status ?? 'evergreen',
      version: 1,
      autosave_stamp: null,
      tags_json: JSON.stringify(input.tags ? tagsOf(input.tags) : [input.isProposal ? 'proposal' : 'note']),
      markdown: normalizeBody(input.markdown ?? `# ${title}\n`),
      updated_at: new Date(this.now()).toISOString(),
      rel_path: rel,
      disk_sha: null,
      file_status: null,
      deleted_at: null,
      conflict: 0,
    };
    const note = this.commit(draft, 'ui', UI_AUTHOR);
    if (input.sessionId && this.link(note.id, input.sessionId, 'created')) this.emitUpdated(note.id, 'link');
    return this.row(note.id)!;
  }

  /** Picks up a disk change the watcher has not delivered yet. */
  private current(id: string): VaultNoteRecord {
    const note = this.row(id);
    if (!note) throw new VaultError(404, 'Note not found');
    if (note.rel_path && this.store.exists(note.rel_path)) {
      this.ingest(note.rel_path);
      if (this.settle.pending.has(note.rel_path)) throw new VaultError(409, 'File is still changing');
    }
    return this.row(id)!;
  }

  private checkBase(note: VaultNoteRecord, baseHash?: string, baseText?: string): void {
    // Before the first autosave the integer version alone identifies the text.
    const checkHash = note.autosave_stamp !== null || baseHash !== undefined;
    if ((checkHash && baseHash !== sha256(note.markdown)) || (baseText !== undefined && baseText !== note.markdown)) {
      if (note.deleted_at) throw new VaultError(409, 'Deleted note changed');
      throw new VaultConflictError(this.detail(note.id));
    }
  }

  public save(
    id: string,
    baseVersion: number,
    markdown: string,
    { autosave, baseText, baseHash }: {
      autosave?: boolean; baseText?: string; baseHash?: string;
    } = {}
  ): NoteDetail {
    const note = this.current(id);
    if (!note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    if (autosave && (note.deleted_at || !this.store.exists(note.rel_path))) throw new VaultError(404, 'Note not found');
    if (autosave && (this.protected(note) || (note.is_proposal && note.status === 'approved'))) {
      throw new VaultConflictError(this.detail(id));
    }
    this.checkBase(note, baseHash, baseText);
    if (autosave && baseHash === undefined && baseText === undefined) throw new VaultConflictError(this.detail(id));
    if (!note.deleted_at && note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    const body = normalizeBody(markdown);
    // Saving a note that was deleted on disk recreates it.
    if (body === note.markdown && (autosave || !note.autosave_stamp) && !note.deleted_at && this.store.exists(note.rel_path)) {
      if (note.conflict) this.db.db.prepare('UPDATE vault_notes SET conflict = 0 WHERE id = ?').run(id);
      return this.detail(id);
    }
    // Autosave rewrites today's dated version in place, which must not happen to text that was reviewed.
    if (autosave && note.autosave_stamp && this.reviewed(note)) autosave = false;
    const now = new Date(this.now());
    const stamp = [now.getFullYear() % 100, now.getMonth() + 1, now.getDate()]
      .map(n => String(n).padStart(2, '0')).join('');
    this.commit(
      {
        ...note,
        markdown: body,
        status: revisedStatus(note, body !== note.markdown, note.title),
        version: autosave ? note.version : note.version + 1,
        autosave_stamp: autosave ? stamp : null,
        // Give successive saves on one integer a strict order, even within a millisecond.
        updated_at: new Date(Math.max(now.getTime(), (Date.parse(note.updated_at) || 0) + 1)).toISOString(),
        conflict: 0,
      },
      autosave ? 'autosave' : 'ui',
      UI_AUTHOR
    );
    return this.detail(id);
  }

  private reviewed(note: VaultNoteRecord): boolean {
    const found = this.db.db
      .prepare(
        'SELECT meta_json FROM vault_note_revisions WHERE note_id = ? AND version = ? AND autosave_stamp = ? ORDER BY id DESC LIMIT 1'
      )
      .get(note.id, note.version, note.autosave_stamp) as { meta_json: string } | undefined;
    return Boolean(found && (JSON.parse(found.meta_json) as { reviewed?: boolean }).reviewed);
  }

  public setStatus(id: string, status: ProposalStatus, baseVersion?: number, baseHash?: string): NoteDetail {
    if (!VALID_STATUSES.has(status)) throw new VaultError(400, 'Unknown status');
    const note = this.current(id);
    if (note.deleted_at || !note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    if (note.delete_pending || !this.store.exists(note.rel_path)) throw new VaultError(409, 'Note missing on disk');
    if (note.conflict_copy && status !== 'evergreen') throw new VaultError(409, 'Conflict copies cannot be reviewed');
    if (note.is_proposal && status === 'evergreen') throw new VaultError(400, 'Invalid proposal status');
    if (note.is_proposal && !Number.isSafeInteger(baseVersion)) throw new VaultError(400, 'Invalid baseVersion');
    if (baseVersion !== undefined && note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    this.checkBase(note, baseHash);
    if (note.status !== status) {
      this.commit(
        // The text is the same, so the version is too. The time still moves on, which is how viewers order it.
        { ...note, status, updated_at: new Date(Math.max(this.now(), (Date.parse(note.updated_at) || 0) + 1)).toISOString() },
        'status',
        UI_AUTHOR
      );
    }
    return this.detail(id);
  }

  private folderPath(domain: DomainName, folder?: string): string {
    if (!isDomain(domain) || (folder !== undefined && !validFolder(folder))) {
      throw new VaultError(400, 'Invalid folder name');
    }
    let dir = this.store.getVaultDir();
    for (const part of [domain, ...(folder?.split('/') ?? [])]) {
      dir = path.join(dir, part);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new VaultError(403, 'Symlinks are not allowed');
      if (stat && !stat.isDirectory()) throw new VaultError(409, 'Path is occupied');
    }
    return dir;
  }

  private mutableFolder(domain: DomainName, folder: string): string {
    if (['Proposals', 'Notes', ARCHIVE_FOLDER, 'Assets', 'Unsorted'].includes(folder)) {
      throw new VaultError(403, 'Protected folder');
    }
    const dir = this.folderPath(domain, folder);
    if (!fs.existsSync(dir)) throw new VaultError(404, 'Folder not found');
    return dir;
  }

  private readonly folderSnapshots = new Map<DomainName, string>();

  private listFolders(domain: DomainName, dirs: string[]): string[] {
    const folders = new Set(['Notes', 'Proposals']);
    for (const dir of dirs) {
      if (!dir.startsWith(domain + '/')) continue;
      const folder = dir.slice(domain.length + 1);
      if (validFolder(folder)) folders.add(folder);
    }
    return [...folders].sort();
  }

  private observeFolders(dirs: string[], changed?: DomainName): void {
    for (const domain of VAULT_DOMAINS) {
      const snapshot = JSON.stringify(this.listFolders(domain, dirs));
      const previous = this.folderSnapshots.get(domain);
      this.folderSnapshots.set(domain, snapshot);
      if (changed === domain || (previous !== undefined && previous !== snapshot)) {
        this.emit({ type: 'folders', domain });
      }
    }
  }

  private foldersChanged(domain: DomainName): void {
    this.observeFolders(this.watcher?.sync() ?? this.store.walk().dirs, domain);
  }

  public createFolder(domain: DomainName, folder: string) {
    const dir = this.folderPath(domain, folder);
    if (!fs.mkdirSync(dir, { recursive: true })) throw new VaultError(409, 'Folder already exists');
    this.foldersChanged(domain);
    return { folder };
  }

  public deleteFolder(domain: DomainName, folder: string) {
    const dir = this.mutableFolder(domain, folder);
    if (fs.readdirSync(dir).length) throw new VaultError(409, 'Folder is not empty');
    fs.rmdirSync(dir);
    this.foldersChanged(domain);
    return { ok: true };
  }

  public renameFolder(domain: DomainName, from: string, to: string) {
    this.mutableFolder(domain, from);
    const target = this.folderPath(domain, to);
    if (to.startsWith(from + '/')) throw new VaultError(400, 'Cannot move a folder inside itself');
    if (fs.existsSync(target)) throw new VaultError(409, 'Folder already exists');
    const destination = domain + '/' + to + '/';
    if (this.db.db.prepare(
      'SELECT 1 FROM vault_notes WHERE deleted_at IS NULL AND substr(rel_path, 1, length(?)) = ? LIMIT 1'
    ).get(destination, destination)) {
      throw new VaultError(409, 'Destination still has indexed notes. Rescan before retrying.');
    }
    const prefix = domain + '/' + from;
    const { files, truncated } = this.store.walk(prefix);
    if (truncated) throw new VaultError(409, 'Cannot read entire folder');
    const changes = files.map((rel) => {
      const note = this.ingest(rel);
      if (!note) throw new VaultError(409, 'Cannot read note');
      return { note, rel, target: domain + '/' + to + rel.slice(prefix.length) };
    });
    this.folderPath(domain, to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const rename = (oldName: string, newName: string) => {
      // Header writes may take time. Recheck every component immediately before the rename.
      const src = this.folderPath(domain, oldName);
      const dst = this.folderPath(domain, newName);
      if (fs.existsSync(dst)) throw new VaultError(409, 'Folder already exists');
      const root = fs.realpathSync.native(this.store.getVaultDir());
      if (fs.realpathSync.native(src) !== path.join(root, domain, oldName) ||
          fs.realpathSync.native(path.dirname(dst)) !== path.dirname(path.join(root, domain, newName))) {
        throw new VaultError(403, 'Folder path changed during rename');
      }
      fs.renameSync(src, dst);
    };
    this.changeLocations(domain, changes, () => rename(from, to), () => rename(to, from));
    this.foldersChanged(domain);
    return { folder: to };
  }

  public moveNote(id: string, folder: string, domain?: DomainName, baseVersion?: number): NoteDetail {
    const note = this.movable(id, undefined, true);
    if (baseVersion !== undefined && note.version !== baseVersion) {
      throw new VaultError(409, 'This note changed since you opened it.');
    }
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    const destination = note.domain === 'UNASSIGNED' ? domain : note.domain;
    if (!destination) throw new VaultError(400, 'domain is required');
    if (!domainsCompatible(note.domain, destination) || (domain && domain !== destination)) {
      throw new VaultError(403, 'Cannot move between domains');
    }
    this.moveFile(note, note.rel_path, destination, folder, 'ui');
    return this.detail(id);
  }

  private moveFile(note: VaultNoteRecord, rel: string, destination: DomainName, folder: string, source: 'ui'): void {
    this.folderPath(destination, folder);
    const desired = destination + '/' + folder + '/' + path.posix.basename(rel);
    if (rel === desired) return;
    const target = this.freeSibling(desired);
    this.changeLocations(destination, [{ note, rel, target }], () => {
      if (!this.store.move(rel, target)) throw new VaultError(409, 'Target already exists');
    }, () => this.store.move(target, rel), source);
    this.watcher?.sync();
  }

  /** Patch at the original paths, then move once. Undo disk changes if the transaction fails. */
  private changeLocations(
    domain: DomainName,
    changes: Array<{ note: VaultNoteRecord; rel: string; target: string }>,
    move: () => void,
    undoMove: () => void,
    source: 'ui' = 'ui'
  ): void {
    const undo: Array<() => void> = [];
    try {
      this.atomically(() => {
        const update = this.db.db.prepare(
          'UPDATE vault_notes SET rel_path = ?, folder = ?, domain = ?, disk_sha = ? WHERE id = ?'
        );
        const parents = new Set<string>();
        for (const { note, rel, target } of changes) {
          const file = this.store.read(rel);
          if (!file || file.sha !== note.disk_sha) throw new VaultError(409, 'Note changed on disk');
          const folder = folderOfPath(target);
          const raw = patchLocation(file.raw, note.id, domain, Boolean(note.is_proposal));
          const sha = sha256(raw);
          if (Buffer.byteLength(raw) > MAX_NOTE_BYTES) throw new VaultError(409, TOO_LARGE);
          if (!this.store.write(rel, raw, file.sha)) throw new VaultError(409, 'Note changed on disk');
          undo.push(() => this.store.write(rel, file.raw, sha));
          parents.add(path.dirname(this.store.resolve(rel)));
          update.run(target, folder, domain, sha, note.id);
        }
        // write() flushed each file. Persist its directory entry too, so recovery
        // can match the new path by ID even if SQLite rolls back after the move.
        for (const parent of parents) {
          const fd = fs.openSync(parent, 'r');
          try {
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
        }
        move();
        undo.push(undoMove);
        for (const { target } of changes) this.settle.accept(target);
      });
    } catch (err) {
      for (const revert of undo.reverse()) this.guard(revert);
      throw err;
    }
    // Remote edits publish once the entire document has been applied.
    if (source === 'ui') {
      for (const { note } of changes) this.emitUpdated(note.id, source);
    }
  }

  // ---- archive ----

  /** The note as it is on disk now, ready to be moved. */
  private movable(id: string, baseVersion?: number, allowUnassigned = false): VaultNoteRecord & { rel_path: string } {
    if (this.detached()) throw new VaultError(503, 'The vault folder is not available');
    const note = this.current(id);
    if (note.deleted_at || !note.rel_path || !this.store.exists(note.rel_path)) {
      throw new VaultError(404, 'Note not found');
    }
    if (!allowUnassigned && note.domain === 'UNASSIGNED') throw new VaultError(400, 'Unsorted notes cannot be archived or restored');
    if (baseVersion !== undefined && note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    return note as VaultNoteRecord & { rel_path: string };
  }

  /** Only the path changes: id, version, status, history and links all stay. */
  private relocate(note: VaultNoteRecord & { rel_path: string }, target: string): void {
    const rel = this.freeSibling(target);
    if (!this.store.move(note.rel_path, rel)) throw new VaultError(409, `${rel} already exists`);
    this.settle.accept(rel);
    this.db.db.prepare('UPDATE vault_notes SET rel_path = ? WHERE id = ?').run(rel, note.id);
    this.watcher?.sync();
  }

  /** Archived proposals retain their archive path inside the trash. */
  public deleteRejected(id: string, domain: DomainName, baseVersion: number, baseHash?: string) {
    return this.deleteNote(id, domain, baseVersion, baseHash, true);
  }

  /** Moves a live note of `domain` to the vault trash; it stays restorable from Trash. */
  public deleteNote(id: string, domain: DomainName, baseVersion: number, baseHash?: string, rejectedOnly = false) {
    const note = this.movable(id);
    if (note.domain !== domain || domainOfPath(note.rel_path) !== domain) {
      throw new VaultError(403, 'Note belongs to another domain');
    }
    if (note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    if (rejectedOnly && (!note.is_proposal || note.status !== 'rejected')) {
      throw new VaultError(409, 'Only rejected proposals can be deleted');
    }
    this.checkBase(note, baseHash);
    if (this.store.read(note.rel_path)?.sha !== note.disk_sha) throw new VaultError(409, 'File changed on disk');
    if (this.protected(note)) throw new VaultError(409, 'Resolve the conflict first');
    const trashPath = this.store.trash(note.rel_path);
    this.db.db.prepare('UPDATE vault_notes SET trash_path = ? WHERE id = ?').run(trashPath, id);
    this.softDelete(id);
    return { trashPath };
  }

  /**
   * Permanently forgets a note that is in Trash: its record, revisions, links and path history.
   * The decision log is append-only and stays. Image embeds in its text are deleted from Assets only
   * when no other note (live or in Trash) mentions them. The note file itself is already gone from
   * the synced folder, so devices have seen an ordinary delete.
   */
  public purge(id: string, domain: DomainName): { id: string; assets: string[]; trash: 'removed' | 'none' | 'left' } {
    if (this.detached()) throw new VaultError(503, 'The vault folder is not available');
    const n = this.row(id);
    if (!n) throw new VaultError(404, 'Note not found');
    if (n.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    if (!n.deleted_at) throw new VaultError(409, 'Only notes in Trash can be purged');
    if (n.returned_path) throw new VaultError(409, 'A file has returned for this note. Restore it or delete it again first');
    if (n.delete_pending || this.protected(n)) throw new VaultError(409, 'Resolve the conflict first');
    if (n.rel_path && this.store.exists(n.rel_path) && this.rowByPath(n.rel_path)?.id === id) {
      throw new VaultError(409, 'A file has returned at this path');
    }
    const assets = this.orphanedAssets(n);
    this.atomically(() => {
      const run = (sql: string) => void this.db.db.prepare(sql).run(id);
      run('DELETE FROM vault_note_revisions WHERE note_id = ?');
      run('DELETE FROM vault_note_links WHERE note_id = ?');
      run('DELETE FROM vault_old_paths WHERE note_id = ?');
      run('DELETE FROM vault_sync_conflicts WHERE note_id = ?');
      run('DELETE FROM vault_identity WHERE note_id = ?');
      run('DELETE FROM vault_notes WHERE id = ?');
    });
    for (const rel of assets) this.store.removeAttachment(rel);
    const trash = this.dropTrashCopies(n);
    this.changedDomain(domain);
    return { id, assets, trash };
  }

  /**
   * Removes the copy of a deleted note that sits in the vault trash: the recorded one, or for older
   * items the single file under `.trash` that carries the note's id. More than one candidate is never
   * guessed at; those are left and reported.
   */
  private dropTrashCopies(n: VaultNoteRecord): 'removed' | 'none' | 'left' {
    try {
      const recorded = n.trash_path;
      const removed = Boolean(recorded && this.store.removeTrashed(recorded));
      const owned = n.rel_path
        ? this.store.trashCopies(n.rel_path).filter((rel) => rel !== recorded &&
            parseNote(this.store.readTrashed(rel) ?? '').meta.id === n.id)
        : [];
      if (owned.length === 1 && !recorded) return this.store.removeTrashed(owned[0]) ? 'removed' : 'left';
      if (owned.length) return 'left';
      return removed ? 'removed' : 'none';
    } catch (err) {
      this.log(`Could not clean the trash copy of ${n.id}: ${err instanceof Error ? err.message : String(err)}`);
      return 'left';
    }
  }

  /** Image files embedded as `![[name]]` that sit next to the note and that nothing else mentions. */
  private orphanedAssets(n: VaultNoteRecord): string[] {
    const names = new Set<string>();
    for (const m of n.markdown.matchAll(/!\[\[([^\]|#\n]+?)(?:\|[^\]\n]*)?\]\]/g)) {
      const name = m[1].trim();
      if (/^[^/\\]+\.(png|jpe?g|gif|webp)$/i.test(name)) names.add(name);
    }
    if (!names.size || !n.rel_path) return [];
    const dir = n.rel_path.split('/').slice(0, -1).join('/');
    const local = dir.replace(new RegExp(`^${n.domain}/${ARCHIVE_FOLDER}(/|$)`), `${n.domain}$1`);
    const others = (this.db.db.prepare('SELECT markdown FROM vault_notes WHERE id != ?').all(n.id) as unknown as Array<{ markdown: string }>)
      .map((o) => o.markdown);
    const found: string[] = [];
    for (const name of names) {
      if (others.some((md) => md.includes(name))) continue;
      const here = [...new Set([`${n.domain}/Assets/${name}`, `${dir}/Assets/${name}`, `${local}/Assets/${name}`])]
        .filter((rel) => this.attachmentExists(rel));
      if (here.length === 1) found.push(here[0]);
    }
    return found;
  }

  private attachmentExists(rel: string): boolean {
    try {
      return fs.lstatSync(path.join(this.store.getVaultDir(), ...rel.split('/'))).isFile();
    } catch {
      return false;
    }
  }

  public archive(id: string, baseVersion?: number): NoteDetail {
    const note = this.movable(id, baseVersion);
    if (!note.is_proposal) throw new VaultError(400, 'Only proposals can be archived');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, 'This proposal is already archived');
    this.relocate(note, archivedPath(note.rel_path));
    this.emitUpdated(id, 'status');
    return this.detail(id);
  }

  /** Proposals this session created, whatever their status: they go with the session. */
  private ownedProposals(sessionId: string): Array<VaultNoteRecord & { rel_path: string }> {
    const ids = this.db.db
      .prepare("SELECT note_id FROM vault_note_links WHERE session_id = ? AND kind = 'created'")
      .all(sessionId) as unknown as Array<{ note_id: string }>;
    const owned: Array<VaultNoteRecord & { rel_path: string }> = [];
    for (const { note_id } of ids) {
      const note = this.row(note_id);
      if (note && !note.deleted_at && note.is_proposal && note.rel_path && note.domain !== 'UNASSIGNED' && this.store.exists(note.rel_path)) {
        owned.push(note as VaultNoteRecord & { rel_path: string });
      }
    }
    return owned;
  }

  /** Archives every proposal the session created, regardless of approval status. Best effort per note. */
  public archiveSessionProposals(sessionId: string): string[] {
    if (this.detached()) return [];
    const done: string[] = [];
    for (const note of this.ownedProposals(sessionId)) {
      if (isArchivedPath(note.rel_path)) continue;
      try {
        this.relocate(note, archivedPath(note.rel_path));
        this.emitUpdated(note.id, 'status');
        done.push(note.id);
      } catch (err) {
        this.log(`Could not archive proposal ${note.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return done;
  }

  /** Moves every proposal the session created, regardless of status, into the vault trash. */
  public deleteSessionProposals(sessionId: string): string[] {
    if (this.detached()) return [];
    const done: string[] = [];
    for (const note of this.ownedProposals(sessionId)) {
      try {
        if (this.protected(note) || this.store.read(note.rel_path)?.sha !== note.disk_sha) continue;
        const trashPath = this.store.trash(note.rel_path);
        this.db.db.prepare('UPDATE vault_notes SET trash_path = ? WHERE id = ?').run(trashPath, note.id);
        this.softDelete(note.id);
        done.push(note.id);
      } catch (err) {
        this.log(`Could not delete proposal ${note.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return done;
  }

  public dismissReturn(id: string, domain: DomainName) {
    const n = this.row(id);
    if (!n?.deleted_at || n.domain !== domain || !n.returned_path || this.reported(n.returned_path) ||
        !this.settle.ready(n.returned_path) || this.store.read(n.returned_path)?.sha !== n.returned_sha) throw new VaultError(409, 'Returned file changed');
    this.store.trash(n.returned_path);
    this.db.db.prepare('UPDATE vault_notes SET returned_path = NULL, returned_sha = NULL WHERE id = ?').run(id);
    this.changedDomain(domain);
    return { deleted: true };
  }

  /** True when `rel` is taken by a live note, a file on disk, or a name differing only by case. */
  private occupied(rel: string, selfId: string): boolean {
    const holder = this.rowByPath(rel);
    if (holder && holder.id !== selfId && !holder.deleted_at) return true;
    if (this.store.exists(rel)) return true;
    const abs = this.store.resolve(rel);
    const dir = path.dirname(abs);
    const name = path.basename(abs).toLowerCase();
    return fs.existsSync(dir) && fs.readdirSync(dir).some((other) => other.toLowerCase() === name);
  }

  /**
   * Where a deleted note comes back to. The original path when free, else the first free `Name (n).md`.
   * A returned file is restored in place. Used by both the preview and `restore`, so they cannot differ.
   */
  public restoreTarget(deleted: VaultNoteRecord): { relPath: string; original: string; renamed: boolean } {
    const original = (deleted.returned_path ?? deleted.rel_path) as string;
    if (deleted.returned_path) return { relPath: original, original, renamed: false };
    let relPath = original;
    for (let n = 1; this.occupied(relPath, deleted.id); n++) relPath = numberedPath(original, n);
    return { relPath, original, renamed: relPath !== original };
  }

  /** Read-only preview of `restore` for a deleted note of `domain`. */
  public restorePreview(id: string, domain: DomainName): { id: string; domain: DomainName; relPath: string; original: string; renamed: boolean } {
    const n = this.row(id);
    if (!n?.deleted_at || !n.rel_path) throw new VaultError(404, 'Deleted note not found');
    if (n.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    return { id, domain, ...this.restoreTarget(n) };
  }

  /** `sessionId` is linked only when none of the note's earlier sessions exists any more. */
  public restore(id: string, sessionId?: string, domain?: DomainName): NoteDetail {
    const deleted = this.row(id);
    if (domain && deleted && deleted.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    if (deleted?.deleted_at && deleted.rel_path) {
      if (deleted.returned_path) {
        if (!this.settle.ready(deleted.returned_path) || this.store.read(deleted.returned_path)?.sha !== deleted.returned_sha ||
            this.ingest(deleted.returned_path, { restoring: true })?.id !== id)
          throw new VaultError(409, 'Returned file changed');
      } else {
        const rel = this.restoreTarget(deleted).relPath;
        this.commit({ ...deleted, rel_path: rel, disk_sha: null }, 'status', UI_AUTHOR);
      }
      // The note is live again: its trash copy would only be a stale duplicate.
      this.dropTrashCopies(deleted);
      this.db.db.prepare('UPDATE vault_notes SET trash_path = NULL WHERE id = ?').run(id);
      return this.detail(id);
    }
    const note = this.movable(id);
    if (!isArchivedPath(note.rel_path)) throw new VaultError(409, 'This note is not archived');
    this.relocate(note, restoredPath(note.rel_path));
    if (sessionId && !this.sessionIds(id).some((known) => this.options.sessionInfo?.(known))) {
      this.link(id, sessionId, 'referenced');
    }
    this.emitUpdated(id, 'status', true);
    return this.detail(id);
  }

  /** Legacy upserts need a text base to replace an autosaved version. */
  public legacySave(input: {
    id: string;
    folder?: string;
    title: string;
    isProposal?: boolean;
    domain?: DomainName;
    projectId?: string;
    status?: ProposalStatus;
    tags?: string[];
    markdown: string;
    baseText?: string;
    baseHash?: string;
  }): VaultNoteRecord {
    const id = input.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    // Legacy saves cannot approve.
    if (input.status === 'approved') input = { ...input, status: undefined };
    const existing = this.row(id);
    if (!existing) {
      return this.create({
        ...input,
        id,
        folder: safeSegment(input.folder || 'Notes', 'Notes'),
        domain: input.domain || 'PERSONAL',
        isProposal: Boolean(input.isProposal),
      });
    }
    const note = this.current(id);
    if (!note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    this.checkBase(note, input.baseHash, input.baseText);
    const body = normalizeBody(input.markdown ?? note.markdown);
    const title = input.title?.trim().replace(/\s*\n\s*/g, ' ') || note.title;
    return this.commit(
      {
        ...note,
        title,
        markdown: body,
        status: note.is_proposal ? revisedStatus(note, body !== note.markdown, title)
          : validStatus(input.status) ?? note.status,
        tags_json: input.tags ? JSON.stringify(tagsOf(input.tags)) : note.tags_json,
        version: note.version + 1,
        autosave_stamp: null,
        updated_at: new Date(this.now()).toISOString(),
      },
      'ui',
      UI_AUTHOR
    );
  }

  // ---- transcript ----

  /** An agent of `sessionId` wrote this file. Returns false when it is not (yet) a note. */
  public recordAgentWrite(abs: string, sessionId: string, tool: 'write' | 'edit'): boolean {
    const rel = this.store.relFromAbsolute(abs);
    if (!rel) return false;
    const existed = Boolean(this.rowByPath(rel));
    const note = this.ingest(rel, { sessionId });
    if (!note) return false;
    const kind: LinkKind = tool === 'write' && (!existed || note.version === 1) ? 'created' : 'edited';
    if (this.link(note.id, sessionId, kind)) this.emitUpdated(note.id, 'link');
    return true;
  }
}
