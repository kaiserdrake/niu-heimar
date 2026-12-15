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
  restoredPath,
  safeSegment,
  sha256,
} from '../vaultfs.js';
import { buildNote, normalizeBody, parseNote, patchHeaderLine, patchLocation, type ParsedNote } from './frontmatter.js';
import { markMigrated, migrateVaultLayout, needsMigration } from './migrate.js';
import { VaultWatcher } from './watcher.js';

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
  return parts[0] !== ARCHIVE_FOLDER && parts[0].toLowerCase() !== 'assets' && parts.every((p) => p && p === safeSegment(p, ''));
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

/** A link may never cross domains; unsorted notes are visible everywhere but WORK. */
export function domainsCompatible(note: NoteDomain, viewer: DomainName): boolean {
  return note === viewer || (note === 'UNASSIGNED' && viewer !== 'WORK');
}

interface IngestContext {
  source?: 'disk' | 'migration';
  sessionId?: string;
  /** Notes found by the boot walk keep their own timestamps. */
  boot?: boolean;
}

export interface RemoteNote {
  version?: number;
  autosaveStamp?: string | null;
  id: string;
  folder: string;
  title: string;
  isProposal: boolean;
  domain: DomainName;
  projectId: string | null;
  author: string;
  status: ProposalStatus;
  tags: string[];
  markdown: string;
  couchRev: string;
  updatedAt: string;
}

export type RemoteOutcome = 'applied' | 'local' | 'skipped' | 'refused';

export interface VaultServiceOptions {
  vaultDir?: string;
  sessionInfo?: (sessionId: string) => SessionInfo | undefined;
  now?: () => number;
  log?: (message: string) => void;
}

export class VaultService {
  public readonly store: VaultFileStore;
  private readonly listeners = new Set<(e: VaultEvent) => void>();
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private watcher: VaultWatcher | null = null;
  private timers: Array<ReturnType<typeof setInterval>> = [];

  constructor(
    private readonly db: HubDatabase,
    private readonly options: VaultServiceOptions = {}
  ) {
    this.store = new VaultFileStore(options.vaultDir);
    this.now = options.now ?? Date.now;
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
    this.reconcile({ source: migrating ? 'migration' : 'disk', boot: true });
    this.materialize();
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
      title: note.title,
      status: note.status,
      tags: parseTags(note.tags_json),
      domain: note.domain,
    });
    if (source === 'status' || source === 'couch') {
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
      last.source === 'disk' &&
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
    for (const rel of files) this.guard(() => void this.ingest(rel, context));
    if (truncated) {
      this.log('vault: walk incomplete (limit or unreadable folder); deletions skipped');
      return;
    }
    const present = new Set(files);
    const rows = this.db.db
      .prepare('SELECT id, rel_path FROM vault_notes WHERE rel_path IS NOT NULL AND deleted_at IS NULL')
      .all() as unknown as Array<{ id: string; rel_path: string }>;
    for (const row of rows) {
      if (!present.has(row.rel_path) && !this.store.exists(row.rel_path)) this.softDelete(row.id);
    }
  }

  /** Handles a batch of changed paths (files or directories): additions first so moves keep their id. */
  public ingestChanged(rels: string[], dirs?: string[]): void {
    if (!fs.existsSync(this.store.getVaultDir()) || this.detached()) return;
    this.observeFolders(dirs ?? this.store.walk().dirs);
    const added = new Set<string>();
    const gone = new Set<string>();
    for (const rel of rels) {
      if (rel.toLowerCase().endsWith('.md') && this.store.exists(rel)) {
        added.add(rel);
        continue;
      }
      for (const file of this.store.walk(rel).files) added.add(file);
      const below = this.db.db
        .prepare(
          `SELECT rel_path FROM vault_notes
           WHERE deleted_at IS NULL AND (rel_path = ? OR substr(rel_path, 1, ?) = ?)`
        )
        .all(rel, rel.length + 1, `${rel}/`) as unknown as Array<{ rel_path: string }>;
      for (const row of below) gone.add(row.rel_path);
    }
    for (const rel of added) this.guard(() => void this.ingest(rel));
    for (const rel of gone) {
      const row = this.rowByPath(rel);
      if (row && !row.deleted_at && !this.store.exists(rel)) this.softDelete(row.id);
    }
  }

  private softDelete(id: string): void {
    this.db.db
      .prepare('UPDATE vault_notes SET deleted_at = ? WHERE id = ?')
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

  /** Brings the index in line with one file. Returns the row, or undefined if the file is not a note. */
  public ingest(rel: string, context: IngestContext = {}): VaultNoteRecord | undefined {
    const file = this.store.read(rel);
    if (!file) {
      if (this.store.size(rel) > MAX_NOTE_BYTES) this.tooLarge(rel);
      return undefined;
    }
    const known = this.rowByPath(rel);
    if (known && !known.deleted_at && known.disk_sha === file.sha) return known;

    const parsed = parseNote(file.raw);
    const { meta, body } = parsed;
    const domain = domainOfPath(rel);
    const metaId = text(meta.id);
    // A different note now sits where one was deleted: its own id decides, not the path.
    const replaced = Boolean(known?.deleted_at && metaId && metaId !== known.id);
    const prior = (replaced ? undefined : known) ?? this.findMoved(metaId, file.sha, domain);
    const source = context.source ?? 'disk';

    const stem = rel.split('/').pop()!.slice(0, -3);
    const folder = folderOfPath(rel);
    const archived = isArchivedPath(rel);
    const restored = Boolean(prior && !archived && isArchivedPath(prior.rel_path));
    // Going into or out of the archive must not change what kind of note it is.
    const isProposal =
      typeof meta.is_proposal === 'boolean'
        ? meta.is_proposal
        : prior && (archived || restored)
          ? Boolean(prior.is_proposal)
          : folder.split('/')[0] === 'Proposals';
    const title = text(meta.title) || /^#\s+(.+)$/m.exec(body)?.[1].trim() || stem;
    const tags = Array.isArray(meta.tags) ? meta.tags.map(String) : isProposal ? ['proposal'] : ['note'];
    const declared = validStatus(meta.status);
    const fileVersion = Number.isInteger(meta.version) && Number(meta.version) > 0 ? Number(meta.version) : 1;
    if (isDomain(meta.domain) && meta.domain !== domain) {
      this.log(`vault: ${rel} declares domain ${meta.domain} but its path makes it ${domain}`);
    }

    // A DB-only row (created before files were canonical) is being matched with its file.
    const adopting = Boolean(prior && !prior.rel_path);
    const bodyChanged = Boolean(prior && prior.markdown.replace(/\r\n/g, '\n').trimEnd() !== body);
    const tagsJson = JSON.stringify(tags);
    const contentChanged = Boolean(prior && (bodyChanged || prior.title !== title || prior.tags_json !== tagsJson));

    let status: ProposalStatus = declared ?? (isProposal ? 'review' : 'evergreen');
    if (prior) {
      // The file's status only counts when the file changed it; otherwise the hub's value stands.
      status = declared && declared !== prior.file_status ? declared : prior.status;
      if (adopting && prior.version > fileVersion) status = prior.status;
    }
    // Only the API sets "approved". The one-time import keeps what existing files already had.
    const importing = source === 'migration' && (!prior || adopting);
    if (!importing) {
      if (prior?.status === 'approved') status = bodyChanged ? 'review' : 'approved';
      else if (status === 'approved') status = prior?.status ?? 'review';
    }

    let raw = file.raw;
    let sha = file.sha;
    // Readers of the file must not see a stale status, above all a stale "approved".
    if (declared && declared !== status) {
      const patched = patchHeaderLine(raw, 'status', status);
      if (patched !== raw && this.store.write(rel, patched, sha)) {
        raw = patched;
        sha = sha256(patched);
      }
    }
    const fileStatus = declared ? (raw === file.raw ? declared : status) : null;

    const changed = !prior || contentChanged || status !== prior.status;
    const moved = Boolean(prior && (prior.rel_path !== rel || prior.domain !== domain || prior.deleted_at));
    const version = !prior
      ? fileVersion
      : changed
        ? Math.max(prior.version, adopting ? fileVersion : 0) + 1
        : prior.version;
    const stamp = prior ? (changed ? null : prior.autosave_stamp)
      : typeof meta.autosave_stamp === 'string' && /^\d{6}$/.test(meta.autosave_stamp) ? meta.autosave_stamp : null;
    if (prior && changed && meta.autosave_stamp !== undefined) {
      const end = raw.indexOf('\n---', 3);
      const header = raw.slice(0, end).replace(/^autosave_stamp:.*\r?\n?/m, '')
        .replace(/^version:.*$/m, `version: ${version}`);
      const patched = header + raw.slice(end);
      if (this.store.write(rel, patched, sha)) sha = sha256(patched);
    }
    const live = !context.boot;
    const updatedAt = prior
      ? changed
        ? iso(live ? undefined : text(meta.updated_at), live ? this.now() : file.mtimeMs)
        : prior.updated_at
      : iso(text(meta.updated_at) || undefined, file.mtimeMs);
    const author = text(meta.author) || prior?.author || 'agent';
    const id = prior?.id ?? this.unusedId(metaId, rel);

    let revisionSource = source as RevisionSource;
    this.atomically(() => {
      if (adopting && prior && contentChanged) {
        this.addRevision({ ...prior, rel_path: rel, disk_sha: null }, 'migration', prior.author);
      }
      this.upsert({
        id,
        folder,
        title,
        is_proposal: isProposal ? 1 : 0,
        domain,
        project_id: text(meta.project_id) || prior?.project_id || null,
        author,
        status,
        version,
        autosave_stamp: stamp,
        tags_json: tagsJson,
        markdown: body,
        couch_rev: prior?.couch_rev ?? null,
        updated_at: updatedAt,
        rel_path: rel,
        disk_sha: sha,
        // A legacy row already on CouchDB that matches its file is in sync.
        couch_sha: adopting && prior?.couch_rev && !contentChanged && status === prior.status
          ? sha
          : prior?.folder === folder ? prior.couch_sha : null,
        file_status: fileStatus,
        deleted_at: null,
        conflict: prior?.conflict ?? 0,
    });

    revisionSource = adopting || source === 'migration' ? 'migration' : contentChanged || !prior ? source : 'status';
    if (changed || adopting) this.addRevision(this.row(id)!, revisionSource, author, context.sessionId);
    });
    const linked = this.linkFromFrontmatter(id, meta);
    if (changed || moved || adopting || linked) this.emitUpdated(id, revisionSource, restored);
    return this.row(id);
  }

  /** The hub cannot index this text, so an approval of the old text must not stand. */
  private tooLarge(rel: string): void {
    const note = this.rowByPath(rel);
    this.log(`vault: ${rel} is over the 1 MiB limit and is not being read`);
    if (!note || note.deleted_at || note.status !== 'approved') return;
    this.store.patchLarge(rel, (raw) => patchHeaderLine(raw, 'status', 'review'));
    this.atomically(() => {
      this.db.db
        .prepare(
          // Without a sha the file is read again in full once it is small enough.
          `UPDATE vault_notes SET status = 'review', file_status = 'review', version = version + 1, autosave_stamp = NULL,
             disk_sha = NULL, updated_at = ? WHERE id = ?`
        )
        .run(new Date(this.now()).toISOString(), note.id);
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
      .run(...columns.map((c) => note[c]));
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
          domain,
          folder: folderOfPath(rel),
          rel_path: rel,
          disk_sha: sha,
          couch_sha: row.couch_rev ? sha : null,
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
    let rel = `${dir}/${base}.md`;
    for (let n = 2; this.rowByPath(rel) || fs.existsSync(this.store.resolve(rel)); n++) rel = `${dir}/${base}-${n}.md`;
    return rel;
  }

  private freeSibling(rel: string): string {
    const stem = rel.slice(0, -3);
    let candidate = rel;
    for (let n = 2; this.rowByPath(candidate) || fs.existsSync(this.store.resolve(candidate)); n++) {
      candidate = `${stem}-${n}.md`;
    }
    return candidate;
  }

  private compose(note: VaultNoteRecord, previous?: ParsedNote): string {
    const keepTitle = !previous || previous.entries.some((e) => e.key === 'title');
    return buildNote(
      [
        ['id', note.id],
        ['title', keepTitle ? note.title : undefined],
        ['folder', note.folder],
        ['is_proposal', Boolean(note.is_proposal)],
        ['domain', note.domain],
        ['project_id', note.project_id],
        ['author', note.author],
        ['status', note.status],
        ['version', note.version],
        ['autosave_stamp', note.autosave_stamp ?? undefined],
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
    if (file && next.disk_sha && file.sha !== next.disk_sha && !next.deleted_at) {
      this.ingest(rel);
      throw new VaultConflictError(this.detail(next.id));
    }
    const content = this.compose(next, file ? parseNote(file.raw) : undefined);
    if (Buffer.byteLength(content) > MAX_NOTE_BYTES) throw new VaultError(413, TOO_LARGE);
    if (!this.store.write(rel, content, file?.sha ?? null)) {
      this.ingest(rel);
      throw new VaultConflictError(this.detail(next.id));
    }
    this.atomically(() => {
      this.upsert({ ...next, disk_sha: sha256(content), file_status: next.status, deleted_at: null });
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
      conflict: Boolean(note.conflict),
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
    const linked = new Set(
      sessionId
        ? (
            this.db.db
              .prepare('SELECT note_id FROM vault_note_links WHERE session_id = ?')
              .all(sessionId) as unknown as Array<{ note_id: string }>
          ).map((r) => r.note_id)
        : []
    );
    const scoped = this.visible(domain).map((note) => {
      const inSession = linked.has(note.id) && (!session || session.domain === domain);
      const inProject = inSession || (session?.domain === domain && note.project_id === session.projectId);
      return { ...this.summary(note), inSession, inProject };
    });
    this.folderPath(domain);
    const folders = this.listFolders(domain, this.store.walk(domain).dirs);
    return {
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
      .filter((n) => n.title.toLowerCase().includes(q) || n.markdown.toLowerCase().includes(q))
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
    const title = input.title.trim();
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
      author: UI_AUTHOR,
      status: input.status ?? (input.isProposal ? 'review' : 'evergreen'),
      version: 1,
      autosave_stamp: null,
      tags_json: JSON.stringify(input.tags ?? [input.isProposal ? 'proposal' : 'note']),
      markdown: normalizeBody(input.markdown ?? `# ${title}\n`),
      couch_rev: null,
      updated_at: new Date(this.now()).toISOString(),
      rel_path: rel,
      disk_sha: null,
      couch_sha: null,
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
    if (note.rel_path && this.store.exists(note.rel_path)) this.ingest(note.rel_path);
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
    if (autosave && (note.conflict || (note.is_proposal && note.status === 'approved'))) {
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

  private moveFile(note: VaultNoteRecord, rel: string, destination: DomainName, folder: string, source: 'ui' | 'couch'): void {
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
    source: 'ui' | 'couch' = 'ui'
  ): void {
    const undo: Array<() => void> = [];
    try {
      this.atomically(() => {
        const update = this.db.db.prepare(
          'UPDATE vault_notes SET rel_path = ?, folder = ?, domain = ?, disk_sha = ?, couch_sha = NULL WHERE id = ?'
        );
        const parents = new Set<string>();
        for (const { note, rel, target } of changes) {
          const file = this.store.read(rel);
          if (!file || file.sha !== note.disk_sha) throw new VaultError(409, 'Note changed on disk');
          const folder = folderOfPath(target);
          const raw = patchLocation(file.raw, note.id, folder, domain, Boolean(note.is_proposal));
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
    this.db.db.prepare('UPDATE vault_notes SET rel_path = ? WHERE id = ?').run(rel, note.id);
    this.watcher?.sync();
  }

  /** Archived proposals retain their archive path inside the trash. */
  public deleteRejected(id: string, domain: DomainName, baseVersion: number, baseHash?: string) {
    const note = this.movable(id);
    if (note.domain !== domain || domainOfPath(note.rel_path) !== domain) {
      throw new VaultError(403, 'Note belongs to another domain');
    }
    if (note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    if (!note.is_proposal || note.status !== 'rejected') {
      throw new VaultError(409, 'Only rejected proposals can be deleted');
    }
    this.checkBase(note, baseHash);
    if (this.store.read(note.rel_path)?.sha !== note.disk_sha) throw new VaultError(409, 'File changed on disk');
    const trashPath = this.store.trash(note.rel_path);
    this.softDelete(id);
    return { trashPath };
  }

  public archive(id: string, baseVersion?: number): NoteDetail {
    const note = this.movable(id, baseVersion);
    if (!note.is_proposal) throw new VaultError(400, 'Only proposals can be archived');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, 'This proposal is already archived');
    this.relocate(note, archivedPath(note.rel_path));
    this.emitUpdated(id, 'status');
    return this.detail(id);
  }

  /** `sessionId` is linked only when none of the note's earlier sessions exists any more. */
  public restore(id: string, sessionId?: string): NoteDetail {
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
    // The old body cannot approve; that is the status PATCH's job.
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
    return this.commit(
      {
        ...note,
        title: input.title || note.title,
        markdown: body,
        // A rewrite of approved text needs a new approval.
        status:
          note.status === 'approved' && body !== note.markdown
            ? 'review'
            : (validStatus(input.status) ?? note.status),
        tags_json: input.tags ? JSON.stringify(input.tags) : note.tags_json,
        version: note.version + 1,
        autosave_stamp: null,
        updated_at: new Date(this.now()).toISOString(),
      },
      'ui',
      UI_AUTHOR
    );
  }

  // ---- transcript + CouchDB ----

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

  public setCouchState(id: string, rev: string | null, sha: string | null): void {
    this.db.db.prepare('UPDATE vault_notes SET couch_rev = ?, couch_sha = ? WHERE id = ?').run(rev, sha, id);
  }

  /**
   * Applies a CouchDB document; the caller has already checked the domain allowlist. Unpushed local
   * text is never overwritten:
   * - 'local': local wins and should be pushed (a differing remote body is kept beside the note);
   * - 'refused': the remote text could not be kept, so it must not be overwritten either.
   */
  public applyRemote(remote: RemoteNote, options: { localChanged?: boolean } = {}): RemoteOutcome {
    let local = this.row(remote.id);
    if (local?.rel_path && this.store.exists(local.rel_path)) {
      this.ingest(local.rel_path);
      local = this.row(remote.id);
    }
    if (local?.deleted_at) return 'skipped';
    if (!local && !ID_RE.test(remote.id)) return 'refused';
    if (typeof remote.folder !== 'string' || !validFolder(remote.folder) || (local && local.domain !== remote.domain)) {
      return 'refused';
    }
    const body = normalizeBody(remote.markdown);
    const remoteVersion = remote.version && Number.isSafeInteger(remote.version) && remote.version > 0 ? remote.version : 1;
    const stamp = typeof remote.autosaveStamp === 'string' && /^\d{6}$/.test(remote.autosaveStamp)
      && (!local || remoteVersion > local.version || (remoteVersion === local.version
        && remote.status === local.status && remote.title === local.title))
      && !(remote.isProposal && remote.status === 'approved') ? remote.autosaveStamp : null;
    // Leaves room for the header the hub adds.
    if (Buffer.byteLength(body) > MAX_NOTE_BYTES - 4096 || (local?.rel_path && this.store.size(local.rel_path) > MAX_NOTE_BYTES)) {
      this.log(`vault: CouchDB note ${remote.id} not applied. ${TOO_LARGE}`);
      return 'refused';
    }

    if (local) {
      const dirty = options.localChanged || !local.couch_sha || local.couch_sha !== local.disk_sha;
      const moved = local.folder !== remote.folder && !isArchivedPath(local.rel_path);
      if (body === local.markdown) {
        if (moved && dirty) {
          this.setCouchState(local.id, remote.couchRev, null);
          return 'local';
        }
        if (!moved && remote.title === local.title && remote.status === local.status && stamp === local.autosave_stamp) {
          this.setCouchState(local.id, remote.couchRev, local.disk_sha);
          return 'skipped';
        }
        if (dirty && Date.parse(iso(local.updated_at, 0)) > Date.parse(iso(remote.updatedAt, 0))) {
          this.setCouchState(local.id, remote.couchRev, null);
          return 'local';
        }
      } else if (dirty && local.rel_path) {
        const suffix = remote.couchRev.replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) || 'remote';
        const rel = `${local.rel_path.slice(0, -3)}.conflict-${suffix}.md`;
        const copy = this.compose({ ...local, autosave_stamp: null, id: rel.slice(0, -3), title: `${remote.title} (conflict)`, markdown: body });
        if (this.store.write(rel, copy, null)) this.ingest(rel);
        else if (!this.store.exists(rel)) return 'refused';
        this.db.db
          .prepare('UPDATE vault_notes SET conflict = 1, couch_rev = ?, couch_sha = NULL WHERE id = ?')
          .run(remote.couchRev, local.id);
        this.emitUpdated(local.id, 'couch');
        return 'local';
      }
      if (moved && local.rel_path) {
        this.moveFile(local, local.rel_path, remote.domain, remote.folder, 'couch');
        local = this.live(remote.id);
        if (body === local.markdown && remote.title === local.title && remote.status === local.status && stamp === local.autosave_stamp) {
          this.setCouchState(local.id, remote.couchRev, local.disk_sha);
          this.emitUpdated(local.id, 'couch');
          return 'applied';
        }
      }
    }

    const rel = local?.rel_path ?? this.unusedPath(remote.domain, remote.folder, remote.id);
    const next: VaultNoteRecord = {
      id: remote.id,
      folder: folderOfPath(rel),
      title: remote.title,
      is_proposal: remote.isProposal ? 1 : 0,
      domain: domainOfPath(rel),
      project_id: remote.projectId,
      author: remote.author,
      status: remote.status,
      version: stamp
        ? remoteVersion
        : Math.max(remoteVersion, local && body === local.markdown ? local.version : (local?.version ?? 0) + 1),
      autosave_stamp: stamp,
      tags_json: JSON.stringify(remote.tags),
      markdown: body,
      couch_rev: remote.couchRev,
      updated_at: iso(remote.updatedAt, this.now()),
      rel_path: rel,
      disk_sha: null,
      couch_sha: null,
      file_status: null,
      deleted_at: null,
      conflict: local?.conflict ?? 0,
    };
    const note = this.commit(next, 'couch', remote.author);
    this.setCouchState(note.id, remote.couchRev, note.disk_sha);
    return 'applied';
  }
}
