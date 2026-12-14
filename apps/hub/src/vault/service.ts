/**
 * Owns every vault mutation. Markdown files are canonical for content; SQLite is the index,
 * history and session links. Everything here is synchronous (fs + node:sqlite), so two mutations
 * can never interleave inside the hub.
 */
import fs from 'node:fs';
import type { HubDatabase } from '../db.js';
import type { DomainName, NoteDomain, ProposalStatus, VaultNoteRecord } from '../types.js';
import {
  ARCHIVE_FOLDER,
  MAX_NOTE_BYTES,
  VaultFileStore,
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
import { buildNote, normalizeBody, parseNote, patchHeaderLine, type ParsedNote } from './frontmatter.js';
import { markMigrated, migrateVaultLayout, needsMigration } from './migrate.js';
import { VaultWatcher } from './watcher.js';

export type RevisionSource = 'disk' | 'ui' | 'couch' | 'migration' | 'status';
export type LinkKind = 'created' | 'edited' | 'referenced';

export interface SessionInfo {
  id: string;
  domain: DomainName;
  projectId: string;
}

export type VaultEvent =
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
  isProposal: boolean;
  domain: NoteDomain;
  status: ProposalStatus;
  version: number;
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
    this.watcher = new VaultWatcher(this.store, (rels) => this.ingestChanged(rels));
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
    const last = this.db.db
      .prepare('SELECT * FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC LIMIT 1')
      .get(note.id) as
      | { id: number; source: string; session_id: string | null; created_at: string; meta_json: string }
      | undefined;
    // An agent's stream of small edits collapses into one revision; approved text is never replaced.
    if (
      last &&
      source === 'disk' &&
      last.source === 'disk' &&
      last.session_id === (sessionId ?? null) &&
      now - Date.parse(last.created_at) < COALESCE_MS &&
      (JSON.parse(last.meta_json) as { status?: string }).status !== 'approved'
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
           (note_id, version, rel_path, meta_json, markdown, sha, source, author, session_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        note.id,
        note.version,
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

  public revisions(id: string): Array<{ version: number; source: string; author: string; createdAt: string }> {
    this.live(id);
    return this.db.db
      .prepare(
        `SELECT version, source, author, created_at AS createdAt FROM vault_note_revisions
         WHERE note_id = ? AND source != 'status' ORDER BY id DESC`
      )
      .all(id) as unknown as Array<{ version: number; source: string; author: string; createdAt: string }>;
  }

  public revision(id: string, version: number): { version: number; markdown: string } {
    this.live(id);
    const found = this.db.db
      .prepare(
        'SELECT version, markdown FROM vault_note_revisions WHERE note_id = ? AND version = ? ORDER BY id DESC LIMIT 1'
      )
      .get(id, version) as unknown as { version: number; markdown: string } | undefined;
    if (!found) throw new VaultError(404, 'Revision not found');
    return { version: found.version, markdown: found.markdown };
  }

  /** Everything for 30 days, then one per day, at most 200. Approved proposals keep all. */
  public prune(): void {
    const notes = this.db.db
      .prepare("SELECT id FROM vault_notes WHERE NOT (is_proposal = 1 AND status = 'approved')")
      .all() as unknown as Array<{ id: string }>;
    const select = this.db.db.prepare(
      'SELECT id, created_at FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC'
    );
    const remove = this.db.db.prepare('DELETE FROM vault_note_revisions WHERE id = ?');
    const cutoff = this.now() - KEEP_ALL_MS;
    for (const { id } of notes) {
      const days = new Set<string>();
      let kept = 0;
      for (const rev of select.all(id) as unknown as Array<{ id: number; created_at: string }>) {
        const old = Date.parse(rev.created_at) < cutoff;
        const day = rev.created_at.slice(0, 10);
        if (kept > 0 && (kept >= MAX_REVISIONS || (old && days.has(day)))) {
          remove.run(rev.id);
          continue;
        }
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
    const { files, truncated } = this.store.walk();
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
  public ingestChanged(rels: string[]): void {
    if (!fs.existsSync(this.store.getVaultDir()) || this.detached()) return;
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
        tags_json: tagsJson,
        markdown: body,
        couch_rev: prior?.couch_rev ?? null,
        updated_at: updatedAt,
        rel_path: rel,
        disk_sha: sha,
        // A legacy row already on CouchDB that matches its file is in sync.
        couch_sha: adopting && prior?.couch_rev && !contentChanged && status === prior.status ? sha : (prior?.couch_sha ?? null),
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
          `UPDATE vault_notes SET status = 'review', file_status = 'review', version = version + 1,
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
      isProposal: Boolean(note.is_proposal),
      domain: note.domain,
      status: note.status,
      version: note.version,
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
    const groups = {
      session: [] as NoteSummary[],
      project: [] as NoteSummary[],
      all: [] as NoteSummary[],
      archived: [] as NoteSummary[],
    };
    for (const note of this.visible(domain)) {
      const group = isArchivedPath(note.rel_path)
        ? groups.archived
        : linked.has(note.id)
        ? groups.session
        : session && note.project_id === session.projectId
          ? groups.project
          : groups.all;
      group.push(this.summary(note));
    }
    return groups;
  }

  public search(domain: DomainName, query: string, includeArchived = false): string[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return this.visible(domain)
      .filter((n) => includeArchived || !isArchivedPath(n.rel_path))
      .filter((n) => n.title.toLowerCase().includes(q) || n.markdown.toLowerCase().includes(q))
      .map((n) => n.id);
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
    if (folder.split('/').some((p) => !p || p !== safeSegment(p, '')) || folder.split('/')[0] === ARCHIVE_FOLDER) {
      throw new VaultError(400, 'Invalid folder name');
    }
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

  public save(id: string, baseVersion: number, markdown: string): NoteDetail {
    const note = this.current(id);
    if (!note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    // A deleted note is recreated whatever the base version; its last disk text stays in history.
    if (!note.deleted_at && note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    const body = normalizeBody(markdown);
    // Saving a note that was deleted on disk recreates it.
    if (body === note.markdown && !note.deleted_at && this.store.exists(note.rel_path)) {
      if (note.conflict) this.db.db.prepare('UPDATE vault_notes SET conflict = 0 WHERE id = ?').run(id);
      return this.detail(id);
    }
    this.commit(
      {
        ...note,
        markdown: body,
        version: note.version + 1,
        updated_at: new Date(this.now()).toISOString(),
        conflict: 0,
      },
      'ui',
      UI_AUTHOR
    );
    return this.detail(id);
  }

  public setStatus(id: string, status: ProposalStatus, baseVersion?: number): NoteDetail {
    if (!VALID_STATUSES.has(status)) throw new VaultError(400, 'Unknown status');
    const note = this.current(id);
    if (note.deleted_at || !note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
    if (baseVersion !== undefined && note.version !== baseVersion) throw new VaultConflictError(this.detail(id));
    if (note.status !== status) {
      this.commit(
        { ...note, status, version: note.version + 1, updated_at: new Date(this.now()).toISOString() },
        'status',
        UI_AUTHOR
      );
    }
    return this.detail(id);
  }

  // ---- archive ----

  /** The note as it is on disk now, ready to be moved. */
  private movable(id: string, baseVersion?: number): VaultNoteRecord & { rel_path: string } {
    if (this.detached()) throw new VaultError(503, 'The vault folder is not available');
    const note = this.current(id);
    if (note.deleted_at || !note.rel_path || !this.store.exists(note.rel_path)) {
      throw new VaultError(404, 'Note not found');
    }
    if (note.domain === 'UNASSIGNED') throw new VaultError(400, 'Unsorted notes cannot be archived or restored');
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

  /** The old `POST /api/vault/notes` body: an upsert by id, last writer wins. */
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
  }): VaultNoteRecord {
    const id = input.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    // The old body cannot approve; that is the status PATCH's job.
    if (input.status === 'approved') input = { ...input, status: undefined };
    const existing = this.row(id);
    if (!existing) {
      return this.create({
        ...input,
        id,
        folder: safeSegment(input.folder || 'Learnings', 'Learnings'),
        domain: input.domain || 'PERSONAL',
        isProposal: Boolean(input.isProposal),
      });
    }
    const note = this.current(id);
    if (!note.rel_path) throw new VaultError(404, 'Note not found');
    if (isArchivedPath(note.rel_path)) throw new VaultError(409, ARCHIVED);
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
    const body = normalizeBody(remote.markdown);
    // Leaves room for the header the hub adds.
    if (Buffer.byteLength(body) > MAX_NOTE_BYTES - 4096 || (local?.rel_path && this.store.size(local.rel_path) > MAX_NOTE_BYTES)) {
      this.log(`vault: CouchDB note ${remote.id} not applied. ${TOO_LARGE}`);
      return 'refused';
    }

    if (local) {
      const dirty = options.localChanged || !local.couch_sha || local.couch_sha !== local.disk_sha;
      if (body === local.markdown) {
        if (remote.title === local.title && remote.status === local.status) {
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
        const copy = this.compose({ ...local, id: rel.slice(0, -3), title: `${remote.title} (conflict)`, markdown: body });
        if (this.store.write(rel, copy, null)) this.ingest(rel);
        else if (!this.store.exists(rel)) return 'refused';
        this.db.db
          .prepare('UPDATE vault_notes SET conflict = 1, couch_rev = ?, couch_sha = NULL WHERE id = ?')
          .run(remote.couchRev, local.id);
        this.emitUpdated(local.id, 'couch');
        return 'local';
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
      version: (local?.version ?? 0) + 1,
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
