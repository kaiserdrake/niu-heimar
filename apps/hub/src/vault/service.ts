/**
 * Owns every vault mutation. Markdown files are canonical for content; SQLite is the index,
 * history and session links. Everything here is synchronous (fs + node:sqlite), so two mutations
 * can never interleave inside the hub.
 */
import path from 'node:path';
import fs from 'node:fs';
import type { HubDatabase } from '../db.js';
import type { DomainName, MemoryStatus, MemoryType, NoteDomain, ProposalStatus, VaultNoteRecord } from '../types.js';
import { redactSecrets } from '../guard.js';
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
import { extractNoteLinks, rebaseLinks } from './noteLinks.js';
import { FileSettle } from './settle.js';
import { VaultWatcher } from './watcher.js';
import { WIKI_CURATOR_ROLE } from '../routing.js';
import { refreshWikiProposals, wikiSections, type WikiPageLink } from './wikiPage.js';
import { WIKI_FOLDER, isProjectFiledFolder, isProjectNotesFolder, isProjectProposalFolder, isProposalFolder, isProtectedWikiFolder, isWikiFolder, wikiAdrNumber, wikiIdentity, wikiPageGeneration, wikiPageId,
  isWikiSpec, validWikiSpecPath, wikiMigrationMove, wikiPaths, wikiProjectFolder, type WikiPath } from './wikiLayout.js';
import { backfillMemoryIndex, removeNoteMemoryIndex, syncNoteMemoryIndex } from './memoryIndexer.js';
import { compileMemoryIndex } from './memoryIndex.js';

import type { AutomationNoteInput, RevisionSource } from './types.js';

export type WikiProject = { id: string; domain: DomainName; name: string; machineId: string };
export type ProjectNoteMove = { id: string; from: string; to: string };

function wikiFileId(note: Pick<VaultNoteRecord, 'id' | 'author' | 'domain' | 'project_id' | 'is_proposal'>): string {
  if (!note.is_proposal && note.author === WIKI_CURATOR_ROLE && note.project_id && note.id === `${wikiPageId(note.project_id)}/${note.domain}`) {
    return wikiPageId(note.project_id);
  }
  return note.id;
}

function wikiManaged(note: Pick<VaultNoteRecord, 'author' | 'folder' | 'is_proposal'>): boolean {
  return !note.is_proposal && !isProjectProposalFolder(note.folder) &&
    (note.author === WIKI_CURATOR_ROLE || isProtectedWikiFolder(note.folder));
}

export const WIKI_WRITE_PROTECTED = 'Wiki pages are managed by the hub';

function assertAgentWritable(note: VaultNoteRecord): void {
  if (isProtectedWikiFolder(note.folder) || (!note.is_proposal && note.author === WIKI_CURATOR_ROLE)) {
    throw new VaultError(403, WIKI_WRITE_PROTECTED);
  }
}

export const WIKI_EDIT_GRACE = 120_000;


/** 'couch' only labels revisions recorded by the retired CouchDB bridge. */
export type { AutomationNoteInput, RevisionSource } from './types.js';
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

export interface MemoryMetaInput {
  memory_type?: MemoryType | null;
  memory_status?: MemoryStatus | null;
  paths?: string[];
  summary?: string;
  source_commit?: string | null;
}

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
  archived: boolean;
  memoryType?: MemoryType | null;
  memoryStatus?: MemoryStatus | null;
  paths?: string[];
  summary?: string;
  sourceCommit?: string | null;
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

const VALID_MEMORY_TYPES = new Set<MemoryType>(['adr', 'module', 'gotcha', 'invariant', 'spec']);
const VALID_MEMORY_STATUSES = new Set<MemoryStatus>(['active', 'needs_review', 'superseded']);
const MAX_MEMORY_PATHS = 15;
const MAX_MEMORY_PATH_LEN = 120;
const MAX_MEMORY_SUMMARY_LEN = 220;
const MAX_SOURCE_COMMIT_LEN = 64;

function validMemoryType(value: unknown): MemoryType | null {
  return typeof value === 'string' && VALID_MEMORY_TYPES.has(value as MemoryType)
    ? (value as MemoryType)
    : null;
}

function validMemoryStatus(value: unknown): MemoryStatus | null {
  return typeof value === 'string' && VALID_MEMORY_STATUSES.has(value as MemoryStatus)
    ? (value as MemoryStatus)
    : null;
}

function normalizeMemoryPaths(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned || cleaned.length > MAX_MEMORY_PATH_LEN) continue;
    if (!out.includes(cleaned)) out.push(cleaned);
    if (out.length >= MAX_MEMORY_PATHS) break;
  }
  return out;
}

function sanitizeSummary(value: string): string {
  const singleLine = redactSecrets(value).replace(/\s*\r?\n\s*/g, ' ').trim();
  return singleLine.length > MAX_MEMORY_SUMMARY_LEN
    ? singleLine.slice(0, MAX_MEMORY_SUMMARY_LEN).trimEnd()
    : singleLine;
}

const METADATA_LINE_RE =
  /^(?:\*\*)?(?:status|scope|source of truth|author|updated|date|supersedes|superseded by|proposal|project|wiki|related)(?:\*\*)?\s*:/i;
const SUMMARY_SECTION_HEADING_RE = /^##\s+(?:summary|overview|context)\s*$/i;

function extractFirstSubstantiveSentence(lines: string[]): string {
  let fence: string | undefined;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const delimiter = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    if (fence || !line) continue;
    if (/^#{1,6}\s/.test(line)) continue;
    if (/^<!--.*-->$/.test(line) || /^(?:---+|\*\*\*+|___+)$/.test(line)) continue;
    if (/^\|/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
    const withoutBullet = line.replace(/^(?:[-*+]|\d+\.)\s+/, '').trim();
    if (!withoutBullet || METADATA_LINE_RE.test(withoutBullet)) continue;
    const cleaned = withoutBullet.replace(/\*\*/g, '').trim();
    if (!cleaned || METADATA_LINE_RE.test(cleaned)) continue;
    const sentenceMatch = /^(.+?[.!?])(?:\s|$)/.exec(cleaned);
    const candidate = sentenceMatch ? sentenceMatch[1] : cleaned;
    const sanitized = sanitizeSummary(candidate);
    if (sanitized) return sanitized;
  }
  return '';
}

function extractSummaryFallback(markdown: string): string {
  const lines = markdown.split(/\r?\n/);

  // Pass 1: Prefer the first substantive sentence from ## Summary / ## Overview / ## Context.
  let fence: string | undefined;
  let inTargetSection = false;
  const sectionLines: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const delimiter = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      if (inTargetSection) sectionLines.push(rawLine);
      continue;
    }
    if (!fence) {
      if (!inTargetSection) {
        if (SUMMARY_SECTION_HEADING_RE.test(line)) {
          inTargetSection = true;
        }
        continue;
      }
      if (/^#{1,2}\s/.test(line)) {
        break;
      }
    }
    if (inTargetSection) sectionLines.push(rawLine);
  }
  if (sectionLines.length > 0) {
    const fromSection = extractFirstSubstantiveSentence(sectionLines);
    if (fromSection) return fromSection;
  }

  // Pass 2: Fall back to the first substantive sentence anywhere in the document.
  return extractFirstSubstantiveSentence(lines);
}

function extractMemoryMeta(
  relPath: string | null | undefined,
  meta: Record<string, unknown>,
  markdown: string,
): {
  memory_type: MemoryType | null;
  memory_status: MemoryStatus | null;
  paths_json: string;
  summary: string;
  source_commit: string | null;
} {
  let memoryType = validMemoryType(meta.memory_type);
  let memoryStatus = validMemoryStatus(meta.memory_status);
  const paths = normalizeMemoryPaths(meta.paths);
  let summary = typeof meta.summary === 'string' && meta.summary.trim() ? sanitizeSummary(meta.summary) : '';
  const rawCommit = typeof meta.source_commit === 'string' ? meta.source_commit.trim() : '';
  const sourceCommit = rawCommit ? rawCommit.slice(0, MAX_SOURCE_COMMIT_LEN) : null;

  const normalizedRel = relPath?.replace(/\\/g, '/') ?? '';
  const archived = isArchivedPath(normalizedRel);

  if (!memoryType && normalizedRel && !archived) {
    const wikiMatch = /^(?:[^/]+\/)?Wiki\/Projects\/[^/]+\/(.+)$/i.exec(normalizedRel);
    if (wikiMatch) {
      const sub = wikiMatch[1];
      if (/^(?:log|_index|index)\.md$/i.test(sub) || /^proposals\//i.test(sub)) {
        memoryType = null;
        memoryStatus = null;
      } else if (/^decisions\/\d{3}-.+\.md$/i.test(sub)) {
        memoryType = 'adr';
        if (!memoryStatus) {
          memoryStatus = /^[-*]?\s*(?:Status:\s*)?Superseded by\b/im.test(markdown) ? 'superseded' : 'active';
        }
      } else if (/^modules\/[^/]+\.md$/i.test(sub)) {
        memoryType = 'module';
      } else if (/^gotchas\/[^/]+\.md$/i.test(sub)) {
        memoryType = 'gotcha';
      } else if (/^specs\/[^/]+\.md$/i.test(sub)) {
        memoryType = 'spec';
      } else if (/^architecture\.md$/i.test(sub)) {
        memoryType = 'invariant';
      } else if (/^runbook\.md$/i.test(sub)) {
        memoryType = 'module';
      }
    }
  } else if (archived && !memoryType) {
    memoryType = null;
    memoryStatus = null;
  }

  if (memoryType && !memoryStatus) {
    memoryStatus = 'active';
  }
  if (memoryType && !summary) {
    summary = extractSummaryFallback(markdown);
  }

  return {
    memory_type: memoryType,
    memory_status: memoryStatus,
    paths_json: JSON.stringify(paths),
    summary,
    source_commit: sourceCommit,
  };
}

const UI_AUTHOR = 'kaiserdrake';
/** Stamped on a file that names no author, and on notes created through the session's vault MCP. */
export const AGENT_AUTHOR = 'agent';
const COALESCE_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
const KEEP_ALL_MS = 30 * DAY_MS;
const TRASH_KEEP_MS = 30 * DAY_MS;
const MAX_REVISIONS = 200;
const RECONCILE_MS = 60_000;
const TOO_LARGE = 'The note is larger than the 1 MiB limit';
const ID_RE = /^[A-Za-z0-9/_ .-]{1,200}$/;
const ARCHIVED = 'This note is archived; restore it first';

function automationBody(input: AutomationNoteInput, current = ''): string {
  switch (input.writeMode) {
    case 'create_only':
    case 'upsert':
      return input.body;
    case 'append':
      return current.trim() ? current.trimEnd() + '\n\n---\n\n' + input.body : input.body;
    case 'replace_section': {
      const heading = input.sectionHeading?.trim();
      if (!heading || /[\r\n]/.test(heading)) throw new VaultError(400, 'Expected a single section heading');
      // Unlike wiki pages, ordinary notes can have more sections after Manual notes.
      let start: number | undefined;
      let fence: string | undefined;
      for (const match of current.matchAll(/^([^\r\n]*)(?:\r?\n|$)/gm)) {
        const line = match[1];
        const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (delimiter) {
          if (!fence) fence = delimiter[1];
          else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
          continue;
        }
        if (fence || !/^ {0,3}#{1,2}[ \t]+/.test(line)) continue;
        if (start !== undefined) {
          return current.slice(0, start) + '\n\n' + input.body.trimEnd() + '\n\n' + current.slice(match.index);
        }
        if (line.trim().replace(/^##[ \t]+/, '') === heading && line.trimStart().startsWith('##')) {
          start = match.index! + line.length;
        }
      }
      const prefix = start === undefined
        ? (current ? current.trimEnd() + '\n\n' : '') + '## ' + heading
        : current.slice(0, start);
      return prefix + '\n\n' + input.body;
    }
    default:
      throw new VaultError(400, 'Unknown automation write mode');
  }
}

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

function noteSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'note';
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
  project?: (projectId: string) => WikiProject | undefined;
  now?: () => number;
  log?: (message: string) => void;
}

/** The per-note database answers a summary needs. */
interface SummaryFacts {
  hasSession(note: VaultNoteRecord): boolean;
  isProtected(note: VaultNoteRecord): boolean;
  formerPaths(note: VaultNoteRecord): string[];
}

export class VaultService {
  public readonly store: VaultFileStore;
  private readonly graphLinks = new Map<string, { fingerprint: string; links: string[] }>();
  private readonly listeners = new Set<(e: VaultEvent) => void>();
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly settle: FileSettle;
  private readonly proposalIndexes = new Map<string, WikiProject>();
  private readonly proposalEditConflicts = new Map<string, { id: string; sha: string }>();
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
    if (event.type === 'deleted') this.graphLinks.delete(event.id);
    const note = event.type === 'updated' ? event.note : event.type === 'deleted' ? this.row(event.id) : undefined;
    if (note?.is_proposal && note.project_id) {
      const project = this.options.project?.(note.project_id);
      if (project?.domain === note.domain) this.proposalIndexes.set(project.id, project);
    }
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
    if (this.db.countNoteFts() === 0 && this.db.listVaultNotes().length > 0) {
      this.guard(() => backfillMemoryIndex(this.db));
    }
    this.watcher = new VaultWatcher(this.store, (rels, dirs) => this.ingestChanged(rels, dirs));
    this.watcher.start();
    const every = (ms: number, task: () => void) => {
      const timer = setInterval(() => this.guard(task), ms);
      timer.unref?.();
      this.timers.push(timer);
    };
    every(500, () => {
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
      if (!this.bootContext) this.refreshProposalIndexes();
    });
    every(RECONCILE_MS, () => {
      this.watcher?.sync();
      this.reconcile();
    });
    every(DAY_MS, () => this.prune());
    // Also at start: a hub restarted more than once a day would otherwise never purge.
    this.guard(() => this.purgeExpiredTrash());
    every(DAY_MS, () => this.purgeExpiredTrash());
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

  private everyPath(id: string): string[] {
    return (this.db.db.prepare('SELECT rel_path FROM vault_old_paths WHERE note_id = ? ORDER BY rowid')
      .all(id) as Array<{ rel_path: string }>).map(row => row.rel_path);
  }

  /** Where a filed note was before the hub moved it under its project. */
  private formerPaths(id: string, domain: NoteDomain, every = this.everyPath(id)): string[] {
    const paths = every
      .filter(rel => domainOfPath(rel) === domain && !isProjectFiledFolder(folderOfPath(rel)));
    return [...new Set(paths.flatMap(rel => isArchivedPath(rel) ? [rel, restoredPath(rel)] : [rel]))];
  }

  public proposalEditPath(id: string): string | undefined {
    const note = this.row(id);
    if (!note?.is_proposal || !isProjectProposalFolder(note.folder)) return;
    return this.formerPaths(id, note.domain)
      .find(rel => /^Proposals(?:\/|$)/i.test(folderOfPath(rel)) && !isArchivedPath(rel) &&
        !this.rowByPath(rel) && !this.store.exists(rel));
  }

  /**
   * Every path `noteAtPath` can resolve to this note: its own and its former ones. A cheap pre-filter for
   * matching many links without a query each; `noteAtPath` still decides.
   */
  public linkPaths(note: VaultNoteRecord): Set<string> {
    const paths = new Set(note.rel_path ? [note.rel_path] : []);
    for (const rel of this.everyPath(note.id)) {
      paths.add(rel);
      if (isArchivedPath(rel)) paths.add(restoredPath(rel));
    }
    return paths;
  }

  /** A current occupant takes precedence over a former path. */
  public noteAtPath(rel: string): VaultNoteRecord | undefined {
    const current = this.rowByPath(rel);
    if (current && !current.deleted_at) return current;
    const domain = domainOfPath(rel);
    if (!isDomain(domain) || !rel.toLowerCase().endsWith('.md')) return;
    const matches = this.db.db.prepare(`SELECT DISTINCT n.* FROM vault_old_paths p JOIN vault_notes n ON n.id = p.note_id
      WHERE p.rel_path IN (?, ?) AND n.domain = ? AND n.deleted_at IS NULL`)
      .all(rel, isArchivedPath(rel) ? rel : archivedPath(rel), domain) as unknown as VaultNoteRecord[];
    const filed = matches.filter(note => note.is_proposal ? isProjectProposalFolder(note.folder)
      : note.author !== WIKI_CURATOR_ROLE && isProjectNotesFolder(note.folder));
    if (filed.length === 1) return filed[0];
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
    if (!note || (!note.is_proposal && note.author === WIKI_CURATOR_ROLE) ||
        !session || !domainsCompatible(note.domain, session.domain)) return false;
    const added = this.db.db
      .prepare(
        'INSERT OR IGNORE INTO vault_note_links (note_id, session_id, kind, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(noteId, sessionId, kind, new Date(this.now()).toISOString());
    if (!note.project_id && session.projectId) {
      this.db.db.prepare('UPDATE vault_notes SET project_id = ? WHERE id = ?').run(session.projectId, noteId);
      if (note.is_proposal && note.rel_path && note.disk_sha) {
        this.db.db.prepare('UPDATE vault_notes SET repair_at = COALESCE(repair_at, ?) WHERE id = ?')
          .run(this.now() + (this.options.quietMs ?? 60_000), noteId);
      }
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
      .prepare("SELECT id, author, is_proposal FROM vault_notes WHERE NOT (is_proposal = 1 AND status = 'approved')")
      .all() as unknown as Array<{ id: string; author: string; is_proposal: number }>;
    const select = this.db.db.prepare(
      'SELECT id, version, autosave_stamp, created_at, author FROM vault_note_revisions WHERE note_id = ? ORDER BY id DESC'
    );
    const remove = this.db.db.prepare('DELETE FROM vault_note_revisions WHERE id = ?');
    const cutoff = this.now() - KEEP_ALL_MS;
    for (const { id, author, is_proposal } of notes) {
      const revisions = select.all(id) as unknown as Array<{
        id: number; version: number; autosave_stamp: string | null; created_at: string; author: string;
      }>;
      const latestCurated = !is_proposal && author === WIKI_CURATOR_ROLE
        ? revisions.find(rev => rev.author === WIKI_CURATOR_ROLE)?.id : undefined;
      const days = new Set<string>();
      const bases = new Set<number>();
      let kept = 0;
      for (const rev of revisions) {
        const old = Date.parse(rev.created_at) < cutoff;
        const day = rev.created_at.slice(0, 10);
        // Keep the integer counterpart of a retained daily snapshot for compare/restore.
        const base = !rev.autosave_stamp && bases.delete(rev.version);
        const reserve = rev.autosave_stamp && !bases.has(rev.version) ? 1 : 0;
        if (!base && rev.id !== latestCurated && (kept + bases.size + reserve >= MAX_REVISIONS || (old && days.has(day)))) {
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
    for (const [rel, conflict] of this.proposalEditConflicts) {
      if (this.store.exists(rel)) continue;
      this.proposalEditConflicts.delete(rel);
      this.emitUpdated(conflict.id, 'disk');
    }
    if (this.bootContext && !this.settle.pending.size && !truncated) {
      this.bootContext = undefined;
      this.materialize();
      this.migrateProjectProposals();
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
    this.clearStaleReports(files);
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
    // Removing a conflict copy by hand settles it: there is no other version left to protect.
    const settledCopy = (n: VaultNoteRecord) => Boolean(n.conflict_copy) && !this.reported(n.rel_path!);
    for (const note of missing.filter(settledCopy)) this.softDelete(note.id, true);
    for (const domain of new Set(rows.map(n => n.domain))) {
      const group = missing.filter(n => n.domain === domain && !this.protected(n) && !settledCopy(n));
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

  /**
   * Reports made by the retired LiveSync bridge: nothing else will ever resolve them. Each one ends
   * when no conflict copy of its note is left.
   */
  private clearStaleReports(files: string[]): void {
    const stale = this.db.db.prepare('SELECT rel_path FROM vault_legacy_conflicts').all() as { rel_path: string }[];
    for (const { rel_path: rel } of stale) {
      const stem = rel.slice(0, -3);
      if (files.some(file => file.startsWith(`${stem}.`) && /^\.(?:sync-)?conflict-/i.test(file.slice(stem.length)))) continue;
      this.db.db.prepare('DELETE FROM vault_sync_conflicts WHERE rel_path = ?').run(rel);
      this.db.db.prepare('DELETE FROM vault_legacy_conflicts WHERE rel_path = ?').run(rel);
      this.changedDomain(domainOfPath(rel));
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

  /** Sync reports vault-relative paths here. A report stays until it is resolved; silence never clears it. */
  public reportConflicts(conflicts: string[], resolved: string[] = []): void {
    for (const rel of [...conflicts, ...resolved]) {
      if (!isDomain(domainOfPath(rel))) throw new VaultError(400, 'Not a vault domain path');
      this.store.resolve(rel);
    }
    for (const rel of resolved) this.db.db.prepare('DELETE FROM vault_sync_conflicts WHERE rel_path = ?').run(rel);
    for (const rel of [...conflicts, ...resolved]) {
      this.db.db.prepare('DELETE FROM vault_legacy_conflicts WHERE rel_path = ?').run(rel);
    }
    for (const rel of conflicts) {
      const note = this.rowByPath(rel);
      this.db.db.prepare('INSERT OR IGNORE INTO vault_sync_conflicts VALUES (?, ?)')
        .run(rel, (note ?? this.noteAtPath(rel))?.id ?? null);
      if (note && note.domain === domainOfPath(rel) && !this.wikiReplaced(note)) {
        this.db.db.prepare(`UPDATE vault_notes SET delete_pending = NULL, deleted_at = NULL,
          returned_path = NULL, returned_sha = NULL WHERE id = ?`).run(note.id);
        this.emitUpdated(note.id, 'disk');
      }
    }
    for (const domain of new Set([...conflicts, ...resolved].map((rel) => domainOfPath(rel) as DomainName))) {
      this.changedDomain(domain);
    }
  }

  // ---- git sync ----

  /** A live note is still indexed at `rel`, so its missing file is not yet an accepted deletion. */
  public holdsNote(rel: string): boolean {
    const note = this.rowByPath(rel);
    return Boolean(note && !note.deleted_at);
  }

  /**
   * The header values the hub owns, which a remote edit may never change. For a remote edit of the
   * text they are what the hub would make of it, so an approval of the old text is not published.
   */
  public hubFields(rel: string, incoming: string): { status: ProposalStatus; version: number; updated_at: string } | undefined {
    const note = this.rowByPath(rel);
    if (!note || note.deleted_at) return undefined;
    const { meta, body } = parseNote(incoming);
    const title = text(meta.title).replace(/\s*\n\s*/g, ' ') || /^#\s+(.+)$/m.exec(body)?.[1].trim() ||
      rel.split('/').pop()!.slice(0, -3);
    const changed = note.markdown.replace(/\r\n/g, '\n').trimEnd() !== body;
    return { status: revisedStatus(note, changed, title), version: note.version, updated_at: note.updated_at };
  }

  /** A decided proposal whose file the hub has not read yet may still lose that decision. */
  public awaitsReview(rel: string, content: string): boolean {
    const note = this.rowByPath(rel);
    return Boolean(note && !note.deleted_at && note.is_proposal &&
      (note.status === 'approved' || note.status === 'changes_requested') && note.disk_sha !== sha256(content));
  }

  /** The sync moved the note's file to Trash, or (null) put it back. */
  public markTrashed(rel: string, trashPath: string | null): void {
    const note = this.rowByPath(rel);
    if (!note || note.deleted_at) return;
    this.db.db.prepare('UPDATE vault_notes SET trash_path = ? WHERE id = ?').run(trashPath, note.id);
    this.settle.forget(rel);
  }

  /** Files the sync just replaced atomically: no settle wait, additions (and so moves) before deletions. */
  public ingestSynced(written: string[], removed: Array<{ rel: string; trashPath: string }>): void {
    this.observeFolders(this.store.walk().dirs);
    for (const rel of written) {
      this.settle.accept(rel);
      this.guard(() => void this.ingest(rel));
      // The sync already kept the hub's values, so there is nothing to warn about.
      this.db.db.prepare('UPDATE vault_notes SET status_warning = NULL WHERE rel_path = ?').run(rel);
    }
    for (const { rel, trashPath } of removed) {
      const note = this.rowByPath(rel);
      if (note && !note.deleted_at && !this.store.exists(rel)) {
        this.guard(() => {
          // Our side had not changed it, so the delete also settles any conflict flag it carried.
          this.db.db.prepare('DELETE FROM vault_sync_conflicts WHERE rel_path = ? OR note_id = ?').run(rel, note.id);
          this.db.db.prepare('UPDATE vault_notes SET trash_path = ?, conflict = 0, conflict_copy = 0 WHERE id = ?')
            .run(trashPath, note.id);
          this.softDelete(note.id);
        });
      }
      // A note that moved keeps no claim on the copy left in Trash.
      this.db.db.prepare('UPDATE vault_notes SET trash_path = NULL WHERE trash_path = ? AND deleted_at IS NULL').run(trashPath);
    }
    this.watcher?.sync();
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

  private softDelete(id: string, settled = false): void {
    if (this.protected(this.live(id)) && !settled) throw new VaultError(409, 'Resolve the conflict first');
    this.db.db
      .prepare('UPDATE vault_notes SET deleted_at = ?, delete_pending = NULL, repair_at = NULL WHERE id = ?')
      .run(new Date(this.now()).toISOString(), id);
    removeNoteMemoryIndex(this.db, id);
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
      (note_id, domain, version, body_hash, title, decision, actor, decided_at, source, project_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(note.id, note.domain, note.version, sha256(note.markdown),
      note.title, note.status, actor, new Date(this.now()).toISOString(), source, note.project_id);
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
      this.db.clearMemoryDerivedIndex();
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
    let metaId = text(parsed.meta.id);
    const redirectConflict = this.proposalEditConflicts.get(rel);
    if (!parsed.error && redirectConflict && redirectConflict.id !== metaId) {
      this.proposalEditConflicts.delete(rel);
      this.emitUpdated(redirectConflict.id, 'disk');
    }
    const headerProjectId = text(parsed.meta.project_id);
    const declaredDomain = parsed.meta.domain;
    const folder = folderOfPath(rel);
    const proposalHeader = typeof parsed.meta.is_proposal === 'boolean' ? parsed.meta.is_proposal : isProposalFolder(folder);
    const wikiHeader = !proposalHeader && !isProjectProposalFolder(folder) && parsed.meta.author === WIKI_CURATOR_ROLE;
    // Vault IDs are global in SQLite. A project page copied from a different domain
    // carries the same logical ID on disk, with a domain-qualified key when necessary.
    if (wikiHeader && headerProjectId && isDomain(declaredDomain)) {
      const identity = wikiIdentity(metaId, headerProjectId, declaredDomain);
      if (identity && !identity.scoped) {
        const scoped = wikiPageId(headerProjectId, identity.page, declaredDomain);
        const ownership = this.db.db.prepare('SELECT domain FROM vault_identity WHERE note_id = ?');
        const original = ownership.get(metaId);
        if (ownership.get(scoped) || (original && original.domain !== declaredDomain)) metaId = scoped;
      }
    }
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
    // An untouched note stays where it is: existing notes move only through migrateProjectNotes.
    const idle = Boolean(unchanged && known.repair_at == null);
    const finish = (note: VaultNoteRecord, announce = true) => {
      const result = !context.boot && !context.rebuilding && (note.is_proposal || !idle)
        ? this.fileProjectNote(note) : note;
      if (announce && result.rel_path !== note.rel_path) this.emitUpdated(note.id, 'migration');
      return result;
    };
    if (unchanged && known.repair_at != null && newlySettled && !context.boot) {
      this.db.db.prepare('UPDATE vault_notes SET repair_at = ? WHERE id = ?')
        .run(this.now() + (this.options.quietMs ?? 60_000), known.id);
      return finish(this.row(known.id)!);
    }
    const repairing = unchanged && known.repair_at != null && known.repair_at <= this.now();
    if (unchanged && known.aliases_json && !repairing &&
        (known.conflict_copy || !namedCopy)) return finish(this.row(known.id)!);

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
      return finish(this.row(known.id)!);
    }

    // A replacement can reuse a fixed wiki path, including after a restart before SQLite committed.
    const incomingWiki = !parsed.error && wikiHeader &&
      headerProjectId && declaredDomain === domain && wikiIdentity(metaId, headerProjectId, domain);
    const oldWiki = known && !known.is_proposal && known.author === WIKI_CURATOR_ROLE && known.project_id === headerProjectId &&
      wikiIdentity(known.id, headerProjectId, domain);
    if (incomingWiki && incomingWiki.page === 'index' && !known && !context.rebuilding) {
      const migration = wikiMigrationMove(body);
      const indexed = this.row(metaId);
      if (migration && indexed?.rel_path === migration.from && indexed.domain === domain &&
          domainOfPath(migration.from) === domain && rel === `${domain}/${migration.folder}/index.md` &&
          this.store.read(migration.from)?.sha === file.sha) {
        // A crash between linking the destination and unlinking the source left the same index twice.
        return undefined;
      }
    }
    if (incomingWiki && oldWiki && incomingWiki.page === oldWiki.page && incomingWiki.generation < oldWiki.generation) {
      const older = this.row(metaId);
      if (older?.deleted_at) this.db.db.prepare('UPDATE vault_notes SET returned_path = ?, returned_sha = ? WHERE id = ?')
        .run(rel, file.sha, older.id);
      return undefined;
    }
    const replaced = Boolean(known && metaId && metaId !== known.id && (known.deleted_at ||
      (incomingWiki && oldWiki && incomingWiki.page === oldWiki.page && incomingWiki.generation > oldWiki.generation)));
    const filed = !context.rebuilding && !context.restoring && (!known || replaced) && !namedCopy &&
      metaId && !isProjectFiledFolder(folder) ? this.row(metaId) : undefined;
    // A deleted or moved-away note is not redirected: its file arriving in Notes is a move back.
    if (filed && filed.domain === domain && (filed.is_proposal ? isProjectProposalFolder(filed.folder)
          : folder === 'Notes' && isProjectNotesFolder(filed.folder) && this.agentWritten(filed) &&
            !filed.deleted_at && filed.rel_path && this.store.exists(filed.rel_path)) &&
        this.formerPaths(filed.id, domain).includes(rel)) {
      return this.redirectIntakeEdit(filed, rel, file.sha, parsed, context.sessionId);
    }
    const indexed = !known && !namedCopy && !context.rebuilding && metaId && isProjectProposalFolder(folder)
      ? this.row(metaId) : undefined;
    // A sync peer can deliver the destination before deleting the source. When both
    // copies are byte-identical, record the rename and let the intake redirect retire the source.
    const syncedFiling = indexed?.is_proposal && !indexed.deleted_at && indexed.domain === domain &&
      indexed.project_id === headerProjectId && this.options.project?.(headerProjectId)?.domain === domain &&
      indexed.disk_sha === file.sha && indexed.rel_path &&
      !isProjectProposalFolder(indexed.folder) && isArchivedPath(indexed.rel_path) === isArchivedPath(rel) &&
      !this.protected(indexed) && this.store.read(indexed.rel_path)?.sha === file.sha ? indexed : undefined;
    const prior = (replaced ? undefined : known) ?? syncedFiling ??
      (namedCopy ? undefined : this.findMoved(metaId, file.sha, domain));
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
    const archived = isArchivedPath(rel);
    const restored = Boolean(prior && !archived && isArchivedPath(prior.rel_path));
    const isProposal = conflictCopy ? false : prior ? Boolean(prior.is_proposal)
      : identity ? Boolean(identity.is_proposal) : proposalHeader;
    const title = text(meta.title).replace(/\s*\n\s*/g, ' ') || /^#\s+(.+)$/m.exec(body)?.[1].trim() || stem;
    const aliases = aliasesOf(meta.aliases, title);
    if (incomingWiki) {
      const logical = wikiPageId(headerProjectId, incomingWiki.page);
      if (metaId !== logical && !aliases.includes(logical)) aliases.push(logical);
    }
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
    const author = prior?.author ?? (text(meta.author) || AGENT_AUTHOR);
    const id = prior?.id ?? this.unusedId(metaId, rel);
    const writer = context.sessionId ? this.options.sessionInfo?.(context.sessionId) : undefined;
    // Before the origin column existed, only the session links were recorded.
    const sessionId = prior
      ? prior.origin_session_id ?? (prior.aliases_json == null ? this.sessionIds(id)[0] : null) ?? null
      : text(meta.session_id) || (isProposal && writer?.domain === domain ? writer.id : null);
    const session = sessionId ? this.options.sessionInfo?.(sessionId) : undefined;
    const projectId = prior?.project_id || ((!prior || isProposal) && (headerProjectId ||
      (session && domainsCompatible(domain, session.domain) ? session.projectId : null))) || null;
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
        id: wikiFileId({ id, domain, project_id: projectId, author, is_proposal: Number(isProposal) }), aliases, is_proposal: isProposal, domain: domain === 'UNASSIGNED' ? undefined : domain,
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
          id: wikiFileId({ id, domain, project_id: projectId, author, is_proposal: Number(isProposal) }), aliases, is_proposal: isProposal, domain: domain === 'UNASSIGNED' ? undefined : domain,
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
    // Reconcile a replacement written before its SQLite transaction completed, or synced in from another device.
    const siblings = !prior && !conflictCopy && incomingWiki && isDomain(domain)
      ? this.wikiPages({ id: headerProjectId, domain })
      : [];
    const generationOf = (note: VaultNoteRecord) => incomingWiki
      ? wikiPageGeneration(note.id, headerProjectId, domain, incomingWiki.page) : 0;
    const replaces = incomingWiki ? siblings.filter(note => !note.replaced &&
      generationOf(note) > 0 && generationOf(note) < incomingWiki.generation) : [];
    const arrivedAfterReplacement = incomingWiki && siblings.some(note => generationOf(note) > incomingWiki.generation);
    let revisionSource = source as RevisionSource;
    const memoryMeta = extractMemoryMeta(rel, meta, body);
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
        memory_type: memoryMeta.memory_type,
        memory_status: memoryMeta.memory_status,
        paths_json: memoryMeta.paths_json,
        summary: memoryMeta.summary,
        source_commit: memoryMeta.source_commit,
      });
      const { headerHash } = syncNoteMemoryIndex(
        this.db,
        { id, rel_path: rel, title, summary: memoryMeta.summary, markdown: body, deleted_at: null },
        { bodyChanged: !prior || bodyChanged },
      );
      this.db.db.prepare('UPDATE vault_notes SET header_hash = ? WHERE id = ?').run(headerHash, id);

    if (arrivedAfterReplacement) {
      this.retireWikiPages([this.row(id)!], updatedAt);
      return;
    }
    this.retireWikiPages(replaces, updatedAt);
    if (context.rebuilding) return;
    if (prior?.is_proposal && status !== prior.status) this.recordDecision(this.row(id)!, 'hub', source);
    revisionSource = adopting || source === 'migration' ? 'migration' : contentChanged || !prior ? source : 'status';
    if (changed || adopting) {
      // A file inherits its note author, but only an actual curator save supplies a merge baseline.
      const revisionAuthor = !isProposal && author === WIKI_CURATOR_ROLE ? 'disk' : author;
      this.addRevision(this.row(id)!, revisionSource, revisionAuthor, context.sessionId);
    }
    };
    if (context.rebuilding) {
      persist();
      return this.row(id);
    }
    this.atomically(persist);
    if (arrivedAfterReplacement) {
      this.changedDomain(domain);
      return undefined;
    }
    for (const page of replaces) {
      if (!page.deleted_at) this.emit({ type: 'deleted', id: page.id });
    }
    const linked = (!prior || adopting) && this.linkFromFrontmatter(id, meta);
    const note = finish(this.row(id)!, false);
    if (warning || stale || prior?.status_warning || changed || moved || adopting || linked ||
        prior?.aliases_json !== aliasesJson || prior?.header_error || note.rel_path !== rel) {
      this.emitUpdated(id, revisionSource, restored);
    }
    return note;
  }

  private redirectIntakeEdit(note: VaultNoteRecord, rel: string, sha: string, edit: ParsedNote,
    sessionId?: string): VaultNoteRecord | undefined {
    const target = note.rel_path!;
    if (edit.error || this.reported(rel) || this.protected(note)) return undefined;
    if (note.deleted_at || note.delete_pending || !this.store.exists(target)) {
      // A replay at the intake path cannot undo a delete at the canonical path.
      if (note.returned_path !== rel || note.returned_sha !== sha) {
        this.db.db.prepare('UPDATE vault_notes SET returned_path = ?, returned_sha = ? WHERE id = ?')
          .run(rel, sha, note.id);
        this.changedDomain(note.domain);
      }
      return undefined;
    }
    const current = this.ingest(target);
    const file = this.store.read(target);
    if (!current || current.id !== note.id || current.header_error || this.protected(current) ||
        !file || file.sha !== current.disk_sha || this.store.read(rel)?.sha !== sha) return undefined;
    const previous = parseNote(file.raw);
    if (previous.error) return undefined;
    const { meta } = edit;
    const body = note.is_proposal ? edit.body : rebaseLinks(edit.body, path.posix.dirname(rel),
      path.posix.dirname(target), file => this.linkedFile(file, known => known === rel ? target : known));
    const title = text(meta.title).replace(/\s*\n\s*/g, ' ') || current.title;
    const tags = Object.hasOwn(meta, 'tags') ? JSON.stringify(tagsOf(meta.tags)) : current.tags_json;
    const aliases = Object.hasOwn(meta, 'aliases') ? JSON.stringify(aliasesOf(meta.aliases, title)) : current.aliases_json;
    const hubFields = new Set(['id', 'folder', 'domain', 'project_id', 'session_id', 'author', 'status', 'version',
      'autosave_stamp', 'updated_at', 'is_proposal', 'title', 'tags', 'aliases']);
    const custom = Object.fromEntries(Object.entries(meta).filter(([key]) => !hubFields.has(key)));
    const header = parseNote(patchFields(file.raw, { ...custom, title, tags: JSON.parse(tags),
      aliases: parseTags(aliases ?? '[]') }, previous));
    const changed = body !== current.markdown || header.header !== previous.header;
    const historical = changed && this.db.db.prepare('SELECT 1 FROM vault_note_revisions WHERE note_id = ? AND sha = ?')
      .get(current.id, sha);
    if (changed && !historical) {
      const version = Number.isSafeInteger(meta.version) ? Number(meta.version) : 1;
      if (version < current.version || current.autosave_stamp) {
        if (this.proposalEditConflicts.get(rel)?.sha !== sha) {
          this.proposalEditConflicts.set(rel, { id: current.id, sha });
          this.emitUpdated(current.id, 'disk');
        }
        return undefined;
      }
      this.commit({
        ...current, title, markdown: body, tags_json: tags, aliases_json: aliases,
        status: revisedStatus(current, body !== current.markdown, title), version: current.version + 1,
        autosave_stamp: null, updated_at: new Date(Math.max(this.now(), Date.parse(current.updated_at) + 1)).toISOString(),
      }, 'disk', current.author === WIKI_CURATOR_ROLE ? 'disk' : current.author, [], { previous: header, sessionId });
    }
    if (!this.reported(rel) && this.store.read(rel)?.sha === sha) {
      this.store.trash(rel, sha);
      this.settle.forget(rel);
      if (this.proposalEditConflicts.delete(rel)) this.emitUpdated(current.id, 'disk');
    }
    return this.row(current.id);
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
    const updateCols = columns.filter((c) => c !== 'id' && c !== 'hit_count' && c !== 'last_accessed_at');
    this.db.db
      .prepare(
        `INSERT INTO vault_notes (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
         ON CONFLICT(id) DO UPDATE SET ${updateCols.map((c) => `${c} = excluded.${c}`).join(', ')}`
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

  private compose(note: VaultNoteRecord, previous?: ParsedNote, memoryMeta?: MemoryMetaInput): string {
    const keepTitle = !previous || previous.entries.has('title');
    const fields: Array<[string, unknown]> = [
      ['id', wikiFileId(note)],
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
    ];
    if (memoryMeta) {
      if (Object.hasOwn(memoryMeta, 'memory_type')) {
        fields.push(['memory_type', memoryMeta.memory_type ?? undefined]);
      } else if (note.memory_type) {
        fields.push(['memory_type', note.memory_type]);
      }
      if (Object.hasOwn(memoryMeta, 'memory_status')) {
        fields.push(['memory_status', memoryMeta.memory_status ?? undefined]);
      } else if (note.memory_status) {
        fields.push(['memory_status', note.memory_status]);
      }
      if (Object.hasOwn(memoryMeta, 'paths')) {
        const paths = normalizeMemoryPaths(memoryMeta.paths);
        fields.push(['paths', paths.length ? paths : undefined]);
      }
      if (Object.hasOwn(memoryMeta, 'summary')) {
        const summary = memoryMeta.summary ? sanitizeSummary(memoryMeta.summary) : '';
        fields.push(['summary', summary || undefined]);
      }
      if (Object.hasOwn(memoryMeta, 'source_commit')) {
        const commit = memoryMeta.source_commit ? memoryMeta.source_commit.trim().slice(0, MAX_SOURCE_COMMIT_LEN) : '';
        fields.push(['source_commit', commit || undefined]);
      }
    }
    return buildNote(fields, note.markdown, previous);
  }

  /** Writes `next` over the note's file and records it. Throws a conflict if the file moved on. */
  private commit(next: VaultNoteRecord, source: RevisionSource, author: string, replaces: VaultNoteRecord[] = [],
    options?: { aliases?: string[]; rawBody?: string; previous?: ParsedNote; sessionId?: string; memoryMeta?: MemoryMetaInput }): VaultNoteRecord {
    if (next.deleted_at) this.assertWikiRestorable(next);
    if (this.detached()) throw new VaultError(503, 'The vault folder is not available');
    let rel = next.rel_path!;
    const holder = this.rowByPath(rel);
    // A deleted note is recreated beside, never over, the note that has since taken its path.
    if (holder && holder.id !== next.id && !holder.deleted_at && !replaces.some(page => page.id === holder.id)) {
      if (author === WIKI_CURATOR_ROLE) throw new VaultError(409, 'Wiki path is occupied');
      rel = this.freeSibling(rel);
      next = { ...next, rel_path: rel };
    }
    const file = this.store.read(rel);
    if (source === 'automation' && Boolean(next.disk_sha) !== Boolean(file)) {
      throw new VaultError(409, 'Automation note path changed on disk');
    }
    if (!file && this.store.size(rel) > MAX_NOTE_BYTES) {
      throw new VaultError(413, 'The file on disk is over the 1 MiB limit; shrink it outside the hub');
    }
    // The file may have changed after current() checked the client's base.
    if ((source === 'autosave' || source === 'disk') && !file) throw new VaultError(404, 'Note not found');
    if (author === WIKI_CURATOR_ROLE && Boolean(next.disk_sha) !== Boolean(file)) {
      throw new VaultError(409, 'Wiki path changed on disk');
    }
    if (next.deleted_at && next.returned_path) throw new VaultError(409, 'Choose whether to restore the returned file');
    if (file && next.deleted_at) throw new VaultError(409, 'A file has returned at this path');
    if (file && next.disk_sha && file.sha !== next.disk_sha && !next.deleted_at) {
      this.ingest(rel);
      throw new VaultConflictError(this.detail(next.id));
    }
    const previous = options?.previous ?? (file ? parseNote(file.raw) : undefined);
    if (next.origin_session_id === undefined) next = { ...next, origin_session_id: this.row(next.id)?.origin_session_id ?? null };
    if (previous?.error) throw new VaultError(409, previous.error);
    const aliases = aliasesOf(previous?.meta.aliases ?? parseTags(next.aliases_json ?? '[]'), next.title);
    if (!next.is_proposal && next.author === WIKI_CURATOR_ROLE && next.project_id) {
      const identity = wikiIdentity(next.id, next.project_id, next.domain);
      const logicalId = wikiPageId(next.project_id, identity?.page);
      if (logicalId !== next.id && !aliases.includes(logicalId)) aliases.push(logicalId);
    }
    if (author === WIKI_CURATOR_ROLE) {
      const oldTitle = this.row(next.id)?.title;
      if (oldTitle && !aliases.includes(oldTitle)) aliases.push(oldTitle);
      for (const alias of options?.aliases ?? []) if (!aliases.includes(alias)) aliases.push(alias);
    }
    next = { ...next, aliases_json: JSON.stringify(aliases), header_error: null };
    const mergedMeta: Record<string, unknown> = { ...(previous?.meta ?? {}) };
    if (options?.memoryMeta) {
      if (Object.hasOwn(options.memoryMeta, 'memory_type')) mergedMeta.memory_type = options.memoryMeta.memory_type;
      if (Object.hasOwn(options.memoryMeta, 'memory_status')) mergedMeta.memory_status = options.memoryMeta.memory_status;
      if (Object.hasOwn(options.memoryMeta, 'paths')) mergedMeta.paths = options.memoryMeta.paths;
      if (Object.hasOwn(options.memoryMeta, 'summary')) mergedMeta.summary = options.memoryMeta.summary;
      if (Object.hasOwn(options.memoryMeta, 'source_commit')) mergedMeta.source_commit = options.memoryMeta.source_commit;
    }
    const resolvedMemory = extractMemoryMeta(rel, mergedMeta, next.markdown);
    next = {
      ...next,
      memory_type: resolvedMemory.memory_type,
      memory_status: resolvedMemory.memory_status,
      paths_json: resolvedMemory.paths_json,
      summary: resolvedMemory.summary,
      source_commit: resolvedMemory.source_commit,
    };
    let content = this.compose(next, previous, options?.memoryMeta);
    if (options?.rawBody !== undefined) {
      const composed = parseNote(content);
      content = content.slice(0, content.length - composed.tail.length) + composed.newline + options.rawBody;
    } else if (author === WIKI_CURATOR_ROLE && previous) {
      const manual = (body: string) => wikiSections(body).find(part => part.heading === 'Manual notes')?.body;
      const originalManual = manual(previous.tail);
      const composedManual = manual(parseNote(content).tail);
      if (originalManual !== undefined && composedManual !== undefined && originalManual !== composedManual) {
        content = content.slice(0, content.length - composedManual.length) + originalManual;
      }
    }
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
      const { headerHash } = syncNoteMemoryIndex(
        this.db,
        { id: next.id, rel_path: rel, title: next.title, summary: next.summary, markdown: next.markdown, deleted_at: null },
        { bodyChanged: !before || before.markdown !== next.markdown },
      );
      this.db.db.prepare('UPDATE vault_notes SET header_hash = ? WHERE id = ?').run(headerHash, next.id);
      this.addRevision(this.row(next.id)!, source, author, options?.sessionId);
      this.retireWikiPages(replaces, next.updated_at);
    });
    const retiredMemoryProjects = new Map<string, { domain: DomainName; projectId: string }>();
    for (const previousPage of replaces) {
      if (!previousPage.deleted_at) this.emit({ type: 'deleted', id: previousPage.id });
      if (previousPage.memory_type && previousPage.project_id && isDomain(previousPage.domain)) {
        retiredMemoryProjects.set(`${previousPage.domain}:${previousPage.project_id}`, {
          domain: previousPage.domain,
          projectId: previousPage.project_id,
        });
      }
    }
    const isIndexPage = /(?:^|\/)_index\.md$/i.test(rel);
    if (!isIndexPage) {
      for (const { domain: d, projectId: pid } of retiredMemoryProjects.values()) {
        this.guard(() => void this.rebuildProjectMemoryIndex(d, pid));
      }
    }
    const note = this.fileProjectNote(this.row(next.id)!);
    this.emitUpdated(note.id, source);
    return this.row(note.id)!;
  }

  // ---- reads ----

  private live(id: string): VaultNoteRecord {
    const note = this.row(id);
    if (!note || note.deleted_at) throw new VaultError(404, 'Note not found');
    return note;
  }

  /** `textHash` is asked for on every tree load; a note is hashed again only when its text differs. */
  private readonly textHashes = new Map<string, { markdown: string; hash: string }>();

  private textHash(note: VaultNoteRecord): string {
    let cached = this.textHashes.get(note.id);
    if (cached?.markdown !== note.markdown) {
      cached = { markdown: note.markdown, hash: sha256(note.markdown) };
      this.textHashes.set(note.id, cached);
    }
    return cached.hash;
  }

  private noteFacts(): SummaryFacts {
    return {
      hasSession: (note) => this.activeSessions(note.id).length > 0,
      isProtected: (note) => this.protected(note),
      formerPaths: (note) => this.formerPaths(note.id, note.domain),
    };
  }

  /** The answers of `noteFacts` for many notes, from one query per table. */
  private batchedNoteFacts(): SummaryFacts {
    const conflictPaths = new Set<string>();
    const conflictIds = new Set<string>();
    for (const row of this.db.db.prepare('SELECT rel_path, note_id FROM vault_sync_conflicts')
      .all() as Array<{ rel_path: string | null; note_id: string | null }>) {
      if (row.rel_path !== null) conflictPaths.add(row.rel_path);
      if (row.note_id !== null) conflictIds.add(row.note_id);
    }
    const writers = new Map<string, string[]>();
    for (const row of this.db.db.prepare("SELECT note_id, session_id FROM vault_note_links WHERE kind != 'referenced'")
      .all() as Array<{ note_id: string; session_id: string }>) {
      const ids = writers.get(row.note_id);
      if (ids) ids.push(row.session_id);
      else writers.set(row.note_id, [row.session_id]);
    }
    const oldPaths = new Map<string, string[]>();
    for (const row of this.db.db.prepare('SELECT note_id, rel_path FROM vault_old_paths ORDER BY rowid')
      .all() as Array<{ note_id: string; rel_path: string }>) {
      const paths = oldPaths.get(row.note_id);
      if (paths) paths.push(row.rel_path);
      else oldPaths.set(row.note_id, [row.rel_path]);
    }
    const sessions = new Map<string, SessionInfo | undefined>();
    const sessionInfo = (id: string) => {
      if (!sessions.has(id)) sessions.set(id, this.options.sessionInfo?.(id));
      return sessions.get(id);
    };
    return {
      hasSession: (note) => (writers.get(note.id) ?? []).some((id) => {
        const info = sessionInfo(id);
        return Boolean(info && !info.archived && domainsCompatible(note.domain, info.domain));
      }),
      isProtected: (note) => Boolean(note.conflict || note.conflict_copy || conflictIds.has(note.id) ||
        (note.rel_path !== null && conflictPaths.has(note.rel_path))),
      formerPaths: (note) => this.formerPaths(note.id, note.domain, oldPaths.get(note.id) ?? []),
    };
  }

  private summary(note: VaultNoteRecord, facts = this.noteFacts()): NoteSummary {
    const oldPaths = (note.is_proposal ? isProjectProposalFolder(note.folder)
      : note.author !== WIKI_CURATOR_ROLE && isProjectNotesFolder(note.folder))
      ? facts.formerPaths(note) : [];
    return {
      id: note.id,
      relPath: note.rel_path ?? '',
      aliases: aliasesOf([...parseTags(note.aliases_json ?? '[]'),
        ...oldPaths.flatMap(rel => [rel.slice(0, -3), rel.slice(note.domain.length + 1, -3)])], note.title),
      ...(note.header_error ? { headerError: note.header_error } : {}),
      folder: note.folder,
      title: note.title,
      hasSession: facts.hasSession(note),
      isProposal: Boolean(note.is_proposal),
      domain: note.domain,
      status: note.status,
      version: note.version,
      autosaveStamp: note.autosave_stamp,
      textHash: this.textHash(note),
      author: note.author,
      updatedAt: iso(note.updated_at, this.now()),
      conflict: facts.isProtected(note) || oldPaths.some(rel => this.proposalEditConflicts.get(rel)?.id === note.id),
      ...(note.status_warning ? { statusWarning: true } : {}),
      archived: isArchivedPath(note.rel_path),
      ...(note.memory_type ? { memoryType: note.memory_type } : {}),
      ...(note.memory_status ? { memoryStatus: note.memory_status } : {}),
      ...(note.paths_json && note.paths_json !== '[]' ? { paths: parseTags(note.paths_json) } : {}),
      ...(note.summary ? { summary: note.summary } : {}),
      ...(note.source_commit ? { sourceCommit: note.source_commit } : {}),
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

  public graph(domain: DomainName) {
    return {
      notes: this.visible(domain).map((note) => {
        const fingerprint = note.disk_sha ?? sha256(note.markdown);
        let cached = this.graphLinks.get(note.id);
        if (cached?.fingerprint !== fingerprint) {
          cached = { fingerprint, links: extractNoteLinks(note.markdown) };
          this.graphLinks.set(note.id, cached);
        }
        return { id: note.id, version: note.version, tags: parseTags(note.tags_json), links: cached.links };
      }),
    };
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
    const facts = this.batchedNoteFacts();
    const scoped = visible.map((note) => {
      const inSession = linked.has(note.id) && (!session || session.domain === domain);
      const inProject = inSession || (session?.domain === domain && note.project_id === session.projectId);
      return { ...this.summary(note, facts), inSession, inProject };
    });
    this.folderPath(domain);
    const folders = this.listFolders(domain, this.store.walk(domain).dirs);
    return {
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

  public uploadFile(input: {
    domain: DomainName;
    folder: string;
    fileName: string;
    content: string;
    sessionId?: string;
    projectId?: string;
  }): VaultNoteRecord {
    const { content, fileName } = input;
    if (typeof content !== 'string') throw new VaultError(400, 'content is required');
    if (Buffer.byteLength(content, 'utf8') > 5 * 1024 * 1024) throw new VaultError(413, 'File exceeds 5 MB');
    if (content.includes('\x00')) throw new VaultError(415, 'Binary files are not supported');
    const extension = typeof fileName === 'string' && fileName.match(/\.(md|markdown|txt)$/i);
    if (!extension) throw new VaultError(415, 'Only Markdown (.md, .markdown) and text (.txt) files are supported');

    const baseName = path.win32.basename(fileName).slice(0, -extension[0].length);
    const parsed = parseNote(content);
    const meta = !parsed.error && parsed.header !== undefined ? parsed.meta : undefined;
    const isProposal = meta?.is_proposal === true;
    return this.create({
      domain: input.domain,
      folder: input.folder,
      sessionId: input.sessionId,
      projectId: input.projectId,
      fileName: noteSlug(baseName),
      title: (typeof meta?.title === 'string' && meta.title.trim()) || baseName.trim() || 'Untitled',
      isProposal,
      tags: meta?.tags !== undefined ? tagsOf(meta.tags) : undefined,
      status: !isProposal && typeof meta?.status === 'string' ? validStatus(meta.status) ?? undefined : undefined,
      markdown: meta ? parsed.body : content,
    });
  }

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
    fileName?: string;
    author?: typeof WIKI_CURATOR_ROLE | 'automation' | typeof AGENT_AUTHOR;
    agent?: boolean;
    wikiReplaces?: VaultNoteRecord[];
    wikiPath?: string;
    memoryMeta?: MemoryMetaInput;
  }): VaultNoteRecord {
    const title = input.title.trim().replace(/\s*\n\s*/g, ' ');
    if (!title) throw new VaultError(400, 'title is required');
    if (!isDomain(input.domain)) throw new VaultError(400, 'Unknown domain');
    const folder = input.folder || (input.isProposal ? 'Proposals' : 'Notes');
    this.folderPath(input.domain, folder);
    if (isProtectedWikiFolder(folder) && input.author !== WIKI_CURATOR_ROLE) throw new VaultError(403, WIKI_WRITE_PROTECTED);
    const session = input.sessionId ? this.options.sessionInfo?.(input.sessionId) : undefined;
    if (session && session.domain !== input.domain) {
      throw new VaultError(400, 'The session belongs to another domain');
    }
    const slug = input.fileName || input.id || noteSlug(title);
    const automation = input.author === 'automation';
    if (automation && (input.wikiPath || input.wikiReplaces)) throw new VaultError(403, WIKI_WRITE_PROTECTED);
    const rel = input.wikiPath ?? this.unusedPath(input.domain, folder, slug);
    if (automation && rel !== `${input.domain}/${folder}/${slug}.md`) throw new VaultError(409, 'Note path unavailable');
    const stem = rel.split('/').pop()!.slice(0, -3);
    const id = input.fileName && input.id ? input.id : this.unusedId(stem, rel);
    if (!ID_RE.test(id) || this.row(id)) throw new VaultError(409, 'Note ID is unavailable');
    const author = input.author ?? UI_AUTHOR;
    const draft: VaultNoteRecord = {
      id,
      folder,
      title,
      is_proposal: input.isProposal ? 1 : 0,
      domain: input.domain,
      project_id: input.projectId || session?.projectId || null,
      origin_session_id: input.sessionId || null,
      author,
      status: input.isProposal ? 'review' : input.status ?? 'evergreen',
      version: 1,
      autosave_stamp: null,
      tags_json: JSON.stringify(input.tags ? tagsOf(input.tags) : [input.isProposal ? 'proposal' : 'note']),
      ...(input.wikiReplaces?.length ? {
        aliases_json: JSON.stringify(aliasesOf(input.wikiReplaces.flatMap(note => [
          note.id, ...parseTags(note.aliases_json ?? '[]'), note.title,
          ...(note.rel_path ? [note.rel_path.slice(0, -3), note.rel_path.slice(note.domain.length + 1, -3),
            path.posix.basename(note.rel_path, '.md')] : []),
        ]), title)),
      } : {}),
      markdown: normalizeBody(input.markdown ?? `# ${title}\n`),
      updated_at: new Date(this.now()).toISOString(),
      rel_path: rel,
      disk_sha: null,
      file_status: null,
      deleted_at: null,
      conflict: 0,
    };
    if (input.agent || automation) assertAgentWritable(draft);
    const note = this.commit(draft, automation ? 'automation' : 'ui', author, input.wikiReplaces,
      input.memoryMeta ? { memoryMeta: input.memoryMeta } : undefined);
    if (input.sessionId && this.link(note.id, input.sessionId, 'created')) this.emitUpdated(note.id, 'link');
    return this.row(note.id)!;
  }

  public upsertAutomationNote(input: AutomationNoteInput) {
    const { domain, targetMode, projectId } = input;
    if (!isDomain(domain)) throw new VaultError(400, 'Unknown domain');
    if (projectId && this.options.project?.(projectId)?.domain !== domain) {
      throw new VaultError(403, 'Project unavailable in this domain');
    }
    const folder = input.folder || (input.isProposal ? 'Proposals' : 'Notes');
    const slug = (input.slug ?? input.noteId)?.trim();
    let existing: VaultNoteRecord | undefined;
    if (targetMode === 'by_id') {
      if (!input.noteId || !ID_RE.test(input.noteId)) throw new VaultError(400, 'Invalid note ID');
      existing = this.row(input.noteId);
    } else if (targetMode === 'by_slug' && input.slug && slug && safeSegment(slug, '') === slug) {
      this.folderPath(domain, folder);
      existing = this.rowByPath(`${domain}/${folder}/${slug}.md`);
    } else {
      throw new VaultError(400, 'Invalid automation note target');
    }
    if (!existing) {
      if (!slug || safeSegment(slug, '') !== slug) throw new VaultError(400, 'Invalid note slug');
      const note = this.create({
        domain, folder, projectId, fileName: slug, id: targetMode === 'by_id' ? input.noteId : undefined,
        title: input.title ?? slug, tags: input.tags, markdown: automationBody(input),
        isProposal: input.isProposal ?? false, agent: true, author: 'automation',
      });
      return { noteId: note.id, relPath: note.rel_path!, title: note.title, version: note.version, created: true, updated: false };
    }
    if (existing.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    assertAgentWritable(existing);
    if (input.writeMode === 'create_only') throw new VaultError(409, 'Note already exists');
    const note = this.current(existing.id);
    if (note.domain !== domain || note.rel_path !== existing.rel_path || note.deleted_at || note.delete_pending ||
        !note.rel_path || !this.store.exists(note.rel_path) || (projectId && note.project_id !== projectId) ||
        (input.isProposal !== undefined && Boolean(note.is_proposal) !== input.isProposal)) {
      throw new VaultError(409, 'Automation note target changed or unavailable');
    }
    const saved = this.save(note.id, note.version, automationBody(input, note.markdown), {
      baseHash: sha256(note.markdown), agent: true, automation: input,
    });
    return { noteId: saved.id, relPath: saved.relPath, title: saved.title, version: saved.version,
      created: false, updated: saved.version !== note.version };
  }

  public wikiAvailable(): boolean {
    const root = this.store.getVaultDir();
    try {
      fs.accessSync(root, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
      return fs.statSync(root).isDirectory() && !this.detached();
    } catch {
      return false;
    }
  }

  public wikiLinkTargets(domain: DomainName, projectId: string, linked: ReadonlySet<string>): Array<{ id: string; title: string }> {
    return (this.db.db.prepare(`SELECT id, title, rel_path, project_id FROM vault_notes
      WHERE domain = ? AND deleted_at IS NULL AND delete_pending IS NULL ORDER BY (project_id = ?) DESC, id`)
      .all(domain, projectId) as Array<{ id: string; title: string; rel_path: string | null; project_id: string | null }>)
      .filter(note => (note.project_id === projectId || linked.has(note.id)) &&
        note.rel_path && domainOfPath(note.rel_path) === domain)
      .map(({ id, title }) => ({ id, title }));
  }

  public wikiPages(project: Pick<WikiProject, 'id' | 'domain'>): Array<VaultNoteRecord & { replaced: number }> {
    const rows = this.db.db.prepare(`SELECT n.*, r.note_id IS NOT NULL AS replaced FROM vault_notes n
      LEFT JOIN wiki_replaced_pages r ON r.note_id = n.id
      WHERE n.domain = ? AND n.project_id = ? AND n.author = ? AND n.is_proposal = 0`)
      .all(project.domain, project.id, WIKI_CURATOR_ROLE) as unknown as Array<VaultNoteRecord & { replaced: number }>;
    return rows.filter(note => !isProjectProposalFolder(note.folder) && wikiIdentity(note.id, project.id, project.domain));
  }

  private retireWikiPages(pages: VaultNoteRecord[], updatedAt: string): void {
    for (const page of pages) {
      const file = page.rel_path && domainOfPath(page.rel_path) === page.domain && this.store.read(page.rel_path);
      const returned = file && parseNote(file.raw).meta.id === wikiFileId(page) ? file : null;
      this.db.db.prepare('INSERT OR IGNORE INTO wiki_replaced_pages VALUES (?)').run(page.id);
      this.db.db.prepare(`UPDATE vault_notes SET deleted_at = COALESCE(deleted_at, ?),
        delete_pending = NULL, repair_at = NULL, returned_path = COALESCE(?, returned_path),
        returned_sha = COALESCE(?, returned_sha) WHERE id = ?`)
        .run(updatedAt, returned ? page.rel_path : null, returned ? returned.sha : null, page.id);
      removeNoteMemoryIndex(this.db, page.id);
    }
  }

  private wikiReplaced(note: VaultNoteRecord): boolean {
    return !note.is_proposal && note.author === WIKI_CURATOR_ROLE &&
      Boolean(this.db.db.prepare('SELECT 1 FROM wiki_replaced_pages WHERE note_id = ?').get(note.id));
  }

  private assertWikiRestorable(note: VaultNoteRecord): void {
    if (note.is_proposal || isProjectProposalFolder(note.folder)) return;
    const identity = note.project_id && wikiIdentity(note.id, note.project_id, note.domain);
    const newer = identity && note.project_id && isDomain(note.domain) &&
      this.wikiPages({ id: note.project_id, domain: note.domain }).some(page =>
        wikiPageGeneration(page.id, note.project_id!, note.domain, identity.page) > identity.generation);
    if (this.wikiReplaced(note) || newer) {
      throw new VaultError(409, 'This project wiki was replaced. Restoring this copy would duplicate the wiki page.');
    }
  }

  public wikiBase(project: WikiProject, page: WikiPath = 'index'): {
    note: NoteDetail | null; rawBody?: string; previous: string; lastEditAt: number; previousVersion?: number;
  } {
    if (!this.wikiAvailable()) throw new VaultError(503, 'Vault unavailable');
    const find = () => this.wikiPages(project).find(note => !note.deleted_at && !note.replaced &&
      wikiPageGeneration(note.id, project.id, project.domain, page));
    let indexed = find();
    if (indexed?.rel_path && !this.store.exists(indexed.rel_path)) {
      this.reconcile();
      indexed = find();
    }
    const fresh = { note: null, previous: '', lastEditAt: 0 };
    if (!indexed) return fresh;
    if (indexed.rel_path && domainOfPath(indexed.rel_path) !== project.domain) {
      throw new VaultError(409, 'Wiki page path does not match the project domain');
    }
    const current = this.current(indexed.id);
    if (current.deleted_at) return fresh;
    if (this.protected(current)) throw new VaultError(409, 'Wiki page needs attention');
    if (!current.rel_path || !this.store.exists(current.rel_path)) return fresh;
    const file = this.store.read(current.rel_path);
    if (current.domain !== project.domain || domainOfPath(current.rel_path) !== project.domain ||
        current.header_error || !file || file.sha !== current.disk_sha) {
      throw new VaultError(409, 'Wiki page is changing or needs attention');
    }
    const revision = this.db.db.prepare(
      'SELECT markdown, sha, version FROM vault_note_revisions WHERE note_id = ? AND author = ? ORDER BY id DESC LIMIT 1'
    ).get(current.id, WIKI_CURATOR_ROLE) as { markdown: string; sha: string | null; version: number } | undefined;
    const lastEditAt = revision?.sha === file.sha ? 0 : Math.max(file.mtimeMs, Date.parse(current.updated_at) || 0);
    // Approval checks must see the actual line endings, before normalizeBody converts CRLF.
    return {
      note: this.detail(current.id), previous: revision?.markdown ?? '', lastEditAt, previousVersion: revision?.version,
      ...(page === 'instructions' ? { rawBody: parseNote(file.raw).tail.replace(/^\r?\n/, '') } : {}),
    };
  }

  public wikiFolder(project: WikiProject, legacyPath?: string): string {
    const root = `${project.domain}/${WIKI_FOLDER}`;
    const pages = this.wikiPages(project);
    const index = pages.find(note => !note.deleted_at && !note.replaced &&
      wikiIdentity(note.id, project.id, project.domain)?.page === 'index');
    const indexFolder = index?.rel_path && wikiProjectFolder(index.rel_path, project.domain);
    if (indexFolder) return `${WIKI_FOLDER}/${indexFolder}`;
    for (const note of pages) {
      const paths = [...(this.db.db.prepare('SELECT rel_path FROM vault_old_paths WHERE note_id = ?')
        .all(note.id) as Array<{ rel_path: string }>).map(row => row.rel_path), note.rel_path];
      for (const rel of paths) {
        const dir = rel && wikiProjectFolder(rel, project.domain);
        if (dir) return `${WIKI_FOLDER}/${dir}`;
      }
    }
    legacyPath ??= index?.rel_path ?? undefined;
    const oldName = legacyPath && legacyPath.slice(0, legacyPath.lastIndexOf('/')) === root
      ? path.posix.basename(legacyPath, '.md') : project.name;
    const preferred = safeSegment(oldName, 'project').replace(/[- .]+$/, '');
    const withMachine = `${preferred.slice(0, 65)}-${safeSegment(project.machineId, 'machine').slice(0, 30)}`;
    const dir = this.folderPath(project.domain, WIKI_FOLDER);
    const used = new Set(fs.existsSync(dir) ? fs.readdirSync(dir).map(name => name.toLowerCase()) : []);
    // Flat files belonging to other projects still reserve their eventual folder name.
    const reserved = new Set<string>();
    for (const note of this.db.db.prepare(`SELECT rel_path FROM vault_notes WHERE domain = ? AND author = ? AND is_proposal = 0 AND project_id != ?
      UNION SELECT p.rel_path FROM vault_old_paths p JOIN vault_notes n ON n.id = p.note_id
        WHERE n.domain = ? AND n.author = ? AND n.is_proposal = 0 AND n.project_id != ?
      UNION SELECT rel_path FROM vault_notes WHERE domain = ? AND is_proposal = 1 AND project_id != ?`)
      .all(project.domain, WIKI_CURATOR_ROLE, project.id, project.domain, WIKI_CURATOR_ROLE, project.id,
        project.domain, project.id) as Array<{ rel_path: string | null }>) {
      if (!note.rel_path) continue;
      if (isProjectProposalFolder(folderOfPath(note.rel_path))) {
        if (domainOfPath(note.rel_path) === project.domain) reserved.add(folderOfPath(note.rel_path).split('/')[2].toLowerCase());
        continue;
      }
      const segment = wikiProjectFolder(note.rel_path, project.domain);
      if (segment) reserved.add(segment.toLowerCase());
      else if (path.posix.dirname(note.rel_path) === root) reserved.add(path.posix.basename(note.rel_path, '.md').toLowerCase());
    }
    const ownNotes: string[] = [];
    const otherNotes = new Set<string>();
    const notesProject = (rel: string) => domainOfPath(rel) === project.domain &&
      isProjectNotesFolder(folderOfPath(rel)) ? folderOfPath(rel).split('/')[2] : undefined;
    for (const { rel_path, project_id } of this.db.db.prepare(`SELECT rel_path, project_id FROM vault_notes
      WHERE domain = ? AND is_proposal = 0 AND project_id IS NOT NULL AND rel_path IS NOT NULL ORDER BY rowid`)
      .all(project.domain) as Array<{ rel_path: string; project_id: string }>) {
      const name = notesProject(rel_path);
      if (!name) continue;
      if (project_id === project.id) ownNotes.push(name);
      else otherNotes.add(name.toLowerCase());
    }
    // A folder left empty by a move is still this project's.
    const formerNotes = (this.db.db.prepare(`SELECT p.rel_path FROM vault_old_paths p JOIN vault_notes n ON n.id = p.note_id
      WHERE n.domain = ? AND n.project_id = ? AND n.is_proposal = 0`).all(project.domain, project.id) as
      Array<{ rel_path: string }>).flatMap(row => notesProject(row.rel_path) ?? []);
    // Proposals can arrive before the first wiki page. Keep their allocated folder,
    // including when the only proposal is archived or in Trash.
    for (const { rel_path } of this.db.db.prepare(`SELECT rel_path FROM vault_notes
      WHERE domain = ? AND project_id = ? AND is_proposal = 1 AND rel_path IS NOT NULL ORDER BY rowid`)
      .all(project.domain, project.id) as Array<{ rel_path: string }>) {
      if (domainOfPath(rel_path) !== project.domain || !isProjectProposalFolder(folderOfPath(rel_path))) continue;
      const folder = path.posix.dirname(folderOfPath(rel_path));
      if (!reserved.has(path.posix.basename(folder).toLowerCase())) return folder;
    }
    // Likewise a folder that so far holds only notes. A note moved into another
    // project's folder must not claim it, so a shared folder needs the matching name.
    for (const name of [...ownNotes, ...formerNotes]) {
      const key = name.toLowerCase();
      if (!reserved.has(key) && (!otherNotes.has(key) ||
          [preferred, withMachine].some(candidate => candidate.toLowerCase() === key))) return `${WIKI_FOLDER}/${name}`;
    }
    for (const candidate of [preferred, withMachine]) {
      if (!used.has(candidate.toLowerCase()) || reserved.has(candidate.toLowerCase())) continue;
      const folder = `${WIKI_FOLDER}/${candidate}`;
      const manual = this.wikiManualSpecs(project.domain, folder);
      if (manual.length && manual.every(note => !note.project_id || note.project_id === project.id)) return folder;
    }
    for (const name of [...reserved, ...otherNotes]) used.add(name);
    let name = preferred;
    if (used.has(name.toLowerCase())) name = withMachine;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${withMachine}-${n}`;
    return `${WIKI_FOLDER}/${name}`;
  }

  private wikiManualSpecs(domain: DomainName, folder: string) {
    const prefix = `${domain}/${folder}/specs/`;
    const notes = this.db.db.prepare(`SELECT id, title, markdown, rel_path, aliases_json, project_id FROM vault_notes
      WHERE domain = ? AND deleted_at IS NULL AND delete_pending IS NULL AND is_proposal = 0 AND author != ?
      AND substr(rel_path, 1, length(?)) = ?`).all(domain, WIKI_CURATOR_ROLE, prefix, prefix) as
      Array<Pick<VaultNoteRecord, 'id' | 'title' | 'markdown' | 'aliases_json' | 'project_id'> & { rel_path: string }>;
    return notes.flatMap(note => {
      const name = note.rel_path.slice(prefix.length);
      if (!/^[^/]+\.md$/i.test(name) || !this.store.exists(note.rel_path)) return [];
      return [{ ...note, page: `specs/${name.slice(0, -3)}` as const }];
    });
  }

  public wikiPageLinks(project: WikiProject, folder: string): WikiPageLink[] {
    const links: WikiPageLink[] = [];
    for (const note of this.wikiPages(project)) {
      if (note.deleted_at || note.replaced || !note.rel_path || domainOfPath(note.rel_path) !== project.domain ||
          !this.store.exists(note.rel_path)) continue;
      const page = wikiIdentity(note.id, project.id, project.domain)!.page;
      links.push({ id: note.id, page, title: note.title, markdown: note.markdown,
        ...(isWikiSpec(page) ? { aliases: parseTags(note.aliases_json ?? '[]') } : {}) });
    }
    for (const note of this.wikiManualSpecs(project.domain, folder)) {
      links.push({ id: note.id, title: note.title, markdown: note.markdown,
        page: note.page, aliases: parseTags(note.aliases_json ?? '[]'), readOnly: true });
    }
    return links;
  }

  public wikiProposalLinks(project: WikiProject, folder: string): Array<Pick<WikiPageLink, 'id' | 'title'>> {
    const rows = this.db.db.prepare(`SELECT id, title, rel_path FROM vault_notes WHERE domain = ?
      AND project_id = ? AND folder = ? AND is_proposal = 1 AND deleted_at IS NULL AND delete_pending IS NULL
      ORDER BY title COLLATE NOCASE, id`).all(project.domain, project.id, folder + '/proposals') as
      Array<{ id: string; title: string; rel_path: string | null }>;
    return rows.filter(row => row.rel_path?.startsWith(`${project.domain}/${folder}/proposals/`) &&
      this.store.exists(row.rel_path)).map(({ id, title }) => ({ id, title }));
  }

  private refreshProposalIndexes(): void {
    for (const [id, project] of this.proposalIndexes) {
      try {
        const base = this.wikiBase(project).note;
        if (base && wikiProjectFolder(base.relPath, project.domain) && !base.archived &&
            !wikiSections(base.markdown).some(part => ['History', 'Current state'].includes(part.heading))) {
          const body = this.store.read(base.relPath);
          if (!body) continue;
          const previous = parseNote(body.raw);
          const raw = previous.tail.replace(/^\r?\n/, '');
          const updated = refreshWikiProposals(raw, this.wikiProposalLinks(project, this.wikiFolder(project)));
          if (normalizeBody(updated) !== base.markdown) {
            this.saveWiki(project, base, updated, { title: base.title, rawBody: updated, hubOnly: true });
          }
        }
        this.proposalIndexes.delete(id);
      } catch (err) {
        if (err instanceof VaultError && (err.statusCode === 409 || err.statusCode === 503)) continue;
        this.proposalIndexes.delete(id);
        this.log(`vault: updating the proposal list for ${project.id}: ${(err as Error).message}`);
      }
    }
  }

  public nextWikiAdr(project: WikiProject): number {
    const ids = this.db.db.prepare('SELECT note_id FROM vault_identity WHERE domain = ? AND is_proposal = 0 AND substr(note_id, 1, length(?)) = ?')
      .all(project.domain, wikiPageId(project.id) + '/', wikiPageId(project.id) + '/');
    return ids.reduce((next, row) => Math.max(next,
      wikiAdrNumber(wikiIdentity(String(row.note_id), project.id, project.domain)?.page ?? '') + 1), 1);
  }

  public assertWikiBase(project: WikiProject, base: NoteDetail | null, page: WikiPath = 'index', hubOnly = false): void {
    const next = this.wikiBase(project, page);
    if (next.note?.id !== base?.id || next.note?.version !== base?.version ||
        next.note?.textHash !== base?.textHash ||
        (!hubOnly && next.lastEditAt > 0 && this.now() < next.lastEditAt + WIKI_EDIT_GRACE)) {
      throw new VaultError(409, 'Wiki page changed while the curator was running');
    }
  }

  public saveWiki(project: WikiProject, base: NoteDetail | null, markdown: string, options: {
    page?: WikiPath; folder?: string; title?: string; aliases?: string[]; rawBody?: string; hubOnly?: boolean;
    memoryMeta?: MemoryMetaInput;
  } = {}): NoteDetail {
    const page = options.page ?? 'index';
    if (!base && isWikiSpec(page) && !validWikiSpecPath(page)) throw new VaultError(400, 'Invalid wiki spec slug');
    this.assertWikiBase(project, base, page, options.hubOnly);
    const { dir, file, tag } = wikiPaths(page);
    const projectTitle = project.name.trim().replace(/\s*\n\s*/g, ' ');
    const defaultPageTitle = page === 'index'
      ? projectTitle
      : page === '_index'
        ? 'Memory Index'
        : file.charAt(0).toUpperCase() + file.slice(1);
    const title = options.title ?? defaultPageTitle;
    let saved: NoteDetail;
    if (!base) {
      const logicalId = wikiPageId(project.id, page);
      const scopedId = wikiPageId(project.id, page, project.domain);
      const older = this.wikiPages(project).filter(note => wikiPageGeneration(note.id, project.id, project.domain, page));
      const rootOwner = this.row(wikiPageId(project.id))?.domain;
      const domainScoped = rootOwner !== undefined && rootOwner !== project.domain;
      let id = domainScoped || this.row(logicalId) ? scopedId : logicalId;
      if (older.length || this.row(id)) {
        let generation = older.reduce((max, note) =>
          Math.max(max, wikiPageGeneration(note.id, project.id, project.domain, page) + 1), 2);
        id = wikiPageId(project.id, page, `${project.domain}-${generation}`);
        while (this.row(id)) id = wikiPageId(project.id, page, `${project.domain}-${++generation}`);
      }
      const folder = (options.folder ?? this.wikiFolder(project)) + dir;
      const rel = `${project.domain}/${folder}/${file}.md`;
      const holder = this.rowByPath(rel);
      this.rejectCaseCollision(rel);
      if (this.reported(rel) || this.occupied(rel, id) && !(
        holder && older.some(note => note.id === holder.id) && !this.store.exists(rel))) {
        throw new VaultError(409, 'Wiki path is occupied or needs attention');
      }
      if (older.some(note => !note.deleted_at && note.rel_path && this.store.exists(note.rel_path))) {
        throw new VaultError(409, 'Wiki page returned while the curator was running');
      }
      saved = this.detail(this.create({ id, domain: project.domain, projectId: project.id, folder,
        title, fileName: file, markdown, isProposal: false, tags: ['wiki', tag], author: WIKI_CURATOR_ROLE,
        wikiReplaces: older, wikiPath: rel, memoryMeta: options.memoryMeta }).id);
    } else {
      const note = this.row(base.id)!;
      const body = normalizeBody(markdown);
      if (body === note.markdown && title === note.title && !options.aliases?.length &&
          options.rawBody === undefined && !options.memoryMeta) return base;
      saved = this.detail(this.commit({ ...note, title, markdown: body, version: note.version + 1, autosave_stamp: null,
        updated_at: new Date(Math.max(this.now(), Date.parse(note.updated_at) + 1)).toISOString() },
        'ui', WIKI_CURATOR_ROLE, [], options).id);
    }
    if (page !== '_index' && (saved.memoryType || base?.memoryType)) {
      this.guard(() => void this.rebuildProjectMemoryIndex(project.domain, project.id));
    }
    return saved;
  }

  public rebuildProjectMemoryIndex(domain: DomainName, projectId: string): VaultNoteRecord | null {
    if (!this.wikiAvailable()) return null;
    const configured = this.options.project?.(projectId);
    const project: WikiProject = configured && configured.domain === domain
      ? configured
      : { id: projectId, domain, name: configured?.name ?? projectId, machineId: configured?.machineId ?? '' };
    const rows = this.db.db.prepare(
      `SELECT id, title, memory_type, memory_status, paths_json, summary, updated_at, rel_path, hit_count, last_accessed_at
       FROM vault_notes
       WHERE domain = ? AND project_id = ? AND deleted_at IS NULL
         AND memory_status = 'active' AND memory_type IS NOT NULL`
    ).all(domain, projectId) as Array<{
      id: string;
      title: string;
      memory_type: MemoryType;
      memory_status: MemoryStatus;
      paths_json: string;
      summary: string;
      updated_at: string;
      rel_path: string | null;
      hit_count: number;
      last_accessed_at: string | null;
    }>;
    const compiled = compileMemoryIndex(project.name, rows);
    const base = this.wikiBase(project, '_index').note;
    if (base && normalizeBody(compiled.markdown) === normalizeBody(base.markdown)) {
      return this.row(base.id) ?? null;
    }
    const saved = this.saveWiki(project, base, compiled.markdown, {
      page: '_index',
      title: 'Memory Index',
      hubOnly: true,
    });
    return this.row(saved.id) ?? null;
  }

  public finishWikiMove(project: WikiProject, base: NoteDetail, folder: string): void {
    const current = this.wikiBase(project).note;
    if (!current || current.id !== base.id || current.version !== base.version || current.textHash !== base.textHash) {
      throw new VaultError(409, 'Wiki page changed during migration');
    }
    const note = this.row(base.id)!;
    const rel = note.rel_path!;
    const target = `${project.domain}/${folder}/index.md`;
    if (rel === target) return;
    this.folderPath(project.domain, folder);
    const copy = this.store.read(target);
    if (this.reported(target) || this.store.read(rel)?.sha !== note.disk_sha ||
        (copy && (copy.sha !== note.disk_sha || this.rowByPath(target))) ||
        (!copy && this.occupied(target, note.id))) {
      throw new VaultError(409, 'Wiki migration target is occupied or needs attention');
    }
    if (copy) fs.unlinkSync(this.store.resolve(rel));
    else if (!this.store.move(rel, target)) throw new VaultError(409, 'Wiki migration target already exists');
    this.settle.accept(target);
    this.db.db.prepare('UPDATE vault_notes SET rel_path = ?, folder = ? WHERE id = ?').run(target, folder, note.id);
    this.watcher?.sync();
    this.emitUpdated(note.id, 'migration');
    this.foldersChanged(project.domain);
  }

  /** Picks up a disk change the watcher has not delivered yet. */
  private current(id: string): VaultNoteRecord {
    const note = this.row(id);
    if (!note) throw new VaultError(404, 'Note not found');
    if (note.rel_path && this.store.exists(note.rel_path)) {
      this.ingest(note.rel_path);
      if (this.settle.pending.has(note.rel_path)) throw new VaultError(409, 'File is still changing');
    }
    if (!note.deleted_at && note.is_proposal && isProjectProposalFolder(note.folder)) {
      for (const rel of this.formerPaths(note.id, note.domain)) {
        const file = this.store.read(rel);
        if (!file || parseNote(file.raw).meta.id !== note.id) continue;
        this.ingest(rel);
        if (this.store.exists(rel)) throw new VaultError(409, 'Proposal edit at the former path needs attention');
      }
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
    { autosave, baseText, baseHash, agent, automation }: {
      automation?: AutomationNoteInput;
      autosave?: boolean; baseText?: string; baseHash?: string; agent?: boolean;
    } = {}
  ): NoteDetail {
    const note = this.current(id);
    if (agent || automation) assertAgentWritable(note);
    if (automation && (automation.domain !== note.domain || autosave || note.deleted_at || note.delete_pending)) {
      throw new VaultError(409, 'Invalid automation save');
    }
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
    const title = automation?.title?.trim().replace(/\s*\n\s*/g, ' ') ?? note.title;
    if (automation && !title) throw new VaultError(400, 'title is required');
    const tags = automation?.tags ? JSON.stringify(tagsOf(automation.tags)) : note.tags_json;
    const status = automation && note.is_proposal ? 'review' : revisedStatus(note, body !== note.markdown, title);
    const unchanged = title === note.title && tags === note.tags_json && status === note.status;
    // Saving a note that was deleted on disk recreates it.
    if (unchanged && body === note.markdown && (autosave || !note.autosave_stamp) && !note.deleted_at && this.store.exists(note.rel_path)) {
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
        title, tags_json: tags, status,
        version: autosave ? note.version : note.version + 1,
        autosave_stamp: autosave ? stamp : null,
        // Give successive saves on one integer a strict order, even within a millisecond.
        updated_at: new Date(Math.max(now.getTime(), (Date.parse(note.updated_at) || 0) + 1)).toISOString(),
        conflict: 0,
      },
      automation ? 'automation' : autosave ? 'autosave' : 'ui',
      automation ? 'automation' : UI_AUTHOR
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
    if (isProtectedWikiFolder(folder) || ['Proposals', 'Notes', ARCHIVE_FOLDER, 'Assets', 'Unsorted'].includes(folder)) {
      throw new VaultError(403, 'Protected folder');
    }
    const dir = this.folderPath(domain, folder);
    if (!fs.existsSync(dir)) throw new VaultError(404, 'Folder not found');
    return dir;
  }

  private userFolderTarget(domain: DomainName, folder: string): string {
    if (folder.toLowerCase() === WIKI_FOLDER.toLowerCase()) {
      throw new VaultError(403, 'Projects is reserved under Wiki');
    }
    if (isProtectedWikiFolder(folder)) throw new VaultError(403, 'Protected folder');
    return this.folderPath(domain, folder);
  }

  private readonly folderSnapshots = new Map<DomainName, string>();

  private listFolders(domain: DomainName, dirs: string[]): string[] {
    // Wiki is a fixed root in every domain, even before the domain has any wiki page.
    const folders = new Set(['Notes', 'Proposals', 'Wiki']);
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
    const dir = this.userFolderTarget(domain, folder);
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
    // The hub files into this folder by name. Its subfolders are the user's.
    if (/^Wiki\/Projects\/[^/]+\/notes$/i.test(from)) throw new VaultError(403, 'Protected folder');
    this.mutableFolder(domain, from);
    const target = this.userFolderTarget(domain, to);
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
      if (wikiManaged(note) || isProtectedWikiFolder(note.folder)) throw new VaultError(403, 'Wiki pages cannot be moved');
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
    this.changeLocations(domain, changes, () => rename(from, to), () => rename(to, from),
      file => file.startsWith(prefix + '/') ? domain + '/' + to + file.slice(prefix.length) : file);
    this.foldersChanged(domain);
    return { folder: to };
  }

  public moveNote(id: string, folder: string, domain?: DomainName, baseVersion?: number): NoteDetail {
    const note = this.movable(id, undefined, true);
    if (wikiManaged(note) || isProtectedWikiFolder(note.folder) || isProtectedWikiFolder(folder)) {
      throw new VaultError(403, 'Wiki pages cannot be moved');
    }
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
    }, () => this.store.move(target, rel), file => file === rel ? target : file, source);
    this.watcher?.sync();
    this.retargetLinks(destination, rel, target);
  }

  /** Patch at the original paths, then move once. Undo disk changes if the transaction fails. */
  private changeLocations(
    domain: DomainName,
    changes: Array<{ note: VaultNoteRecord; rel: string; target: string }>,
    move: () => void,
    undoMove: () => void,
    relocated: (file: string) => string,
    source: 'ui' = 'ui'
  ): void {
    const undo: Array<() => void> = [];
    const rewritten: string[] = [];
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
          const patched = patchLocation(file.raw, wikiFileId(note), domain, Boolean(note.is_proposal));
          // A proposal's text is what was approved, so it is never rewritten.
          const raw = note.is_proposal ? patched : this.movedText(patched, rel, target, relocated);
          const sha = sha256(raw);
          if (Buffer.byteLength(raw) > MAX_NOTE_BYTES) throw new VaultError(409, TOO_LARGE);
          if (!this.store.write(rel, raw, file.sha)) throw new VaultError(409, 'Note changed on disk');
          undo.push(() => this.store.write(rel, file.raw, sha));
          parents.add(path.dirname(this.store.resolve(rel)));
          // A rewritten body keeps the old hash, so the ingest below records it as an edit.
          update.run(target, folder, domain, raw === patched ? sha : note.disk_sha, note.id);
          if (raw !== patched) rewritten.push(target);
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
    for (const target of rewritten) this.guard(() => void this.ingest(target, { source: 'migration' }));
    // Remote edits publish once the entire document has been applied.
    if (source === 'ui') {
      for (const { note } of changes) this.emitUpdated(note.id, source);
    }
  }

  // ---- archive ----

  /**
   * Written by an agent: its author is a role, not the user, the curator or an automation
   * (automations find their notes again by folder). `agent` is also what a file without an
   * author gets, hand-written ones included, so that one also needs a session.
   */
  private agentWritten(note: VaultNoteRecord): boolean {
    if ([UI_AUTHOR, WIKI_CURATOR_ROLE, 'automation'].includes(note.author)) return false;
    return note.author !== AGENT_AUTHOR || Boolean(note.origin_session_id || this.db.db.prepare(
      "SELECT 1 FROM vault_note_links WHERE note_id = ? AND kind = 'created'").get(note.id));
  }

  /** Where a note belongs under its project; `rel` when it stays put. */
  private projectDestination(note: VaultNoteRecord, rel: string): string {
    const project = note.project_id ? this.options.project?.(note.project_id) : undefined;
    if (!project || project.domain !== note.domain || domainOfPath(rel) !== project.domain) return rel;
    // Only the Notes inbox is filed, and a note someone has moved elsewhere before is left alone.
    if (!note.is_proposal && (note.conflict_copy || !this.agentWritten(note) ||
        [rel, ...this.everyPath(note.id)].some(known => folderOfPath(known) !== 'Notes'))) return rel;
    const sub = note.is_proposal ? 'proposals' : 'notes';
    const target = `${project.domain}/${this.wikiFolder(project)}/${sub}/${path.posix.basename(rel)}`;
    return isArchivedPath(rel) ? archivedPath(target) : target;
  }

  /** Where the file a relative link named is after a move; undefined when the link names no file. */
  private linkedFile(file: string, relocated: (file: string) => string): string | undefined {
    if (this.attachmentExists(file)) return relocated(file);
    // A note filed earlier is still reached by its former path.
    const filed = this.noteAtPath(file)?.rel_path;
    return filed ? relocated(filed) : undefined;
  }

  /** The text of the note at `rel` once it is at `target`, with its relative links still right. */
  private movedText(raw: string, rel: string, target: string,
    relocated = (file: string) => file === rel ? target : file): string {
    const { tail } = parseNote(raw);
    return raw.slice(0, raw.length - tail.length) + rebaseLinks(tail, path.posix.dirname(rel),
      path.posix.dirname(target), file => this.linkedFile(file, relocated));
  }

  /**
   * Filed agent notes that link a moved note by relative path follow it. Other notes are left as
   * written: ingesting a loose one here would file it, and the rest are not the hub's to edit.
   */
  private retargetLinks(domain: NoteDomain, from: string, to: string): void {
    const rows = this.db.db.prepare(`SELECT * FROM vault_notes WHERE domain = ? AND deleted_at IS NULL
      AND delete_pending IS NULL AND is_proposal = 0 AND rel_path IS NOT NULL AND rel_path != ?
      AND (instr(markdown, '](') > 0 OR instr(markdown, ']:') > 0)`).all(domain, to) as unknown as VaultNoteRecord[];
    for (const note of rows) {
      const rel = note.rel_path!;
      if (!isProjectNotesFolder(note.folder) || note.header_error || wikiManaged(note) ||
          !this.agentWritten(note) || this.protected(note)) continue;
      this.guard(() => {
        const file = this.store.read(rel);
        if (!file || file.sha !== note.disk_sha || !this.settle.ready(rel)) return;
        const { tail } = parseNote(file.raw);
        const dir = path.posix.dirname(rel);
        const raw = file.raw.slice(0, file.raw.length - tail.length) +
          rebaseLinks(tail, dir, dir, linked => linked === from ? to : undefined);
        if (raw === file.raw || Buffer.byteLength(raw) > MAX_NOTE_BYTES || !this.store.write(rel, raw, file.sha)) return;
        this.settle.accept(rel);
        this.ingest(rel, { source: 'migration' });
      });
    }
  }

  /** `expected` refuses any destination other than the one that was previewed. */
  private fileProjectNote(note: VaultNoteRecord, expected?: string): VaultNoteRecord {
    const { rel_path: rel, disk_sha: sha } = note;
    if (!rel || !sha || note.deleted_at || note.delete_pending || note.header_error ||
        this.protected(note)) return note;
    let filed = note;
    this.guard(() => {
      const desired = this.projectDestination(note, rel);
      if (desired === rel || this.reported(desired)) return;
      let target = desired;
      for (let n = 1; this.occupied(target, note.id) || this.reported(target); n++) target = numberedPath(desired, n);
      if (expected !== undefined && target !== expected) return;
      const file = this.store.read(rel);
      if (!this.settle.ready(rel) || file?.sha !== sha) return;
      // Links are rewritten before the move, so no failure can leave a filed note with broken ones.
      const raw = note.is_proposal ? file.raw : this.movedText(file.raw, rel, target);
      if (Buffer.byteLength(raw) > MAX_NOTE_BYTES) {
        this.log(`vault: not filing ${rel}: rewriting its links would pass the 1 MiB limit`);
        return;
      }
      const moved = sha256(raw);
      if (raw !== file.raw && !this.store.write(rel, raw, sha)) return;
      let renamed = false;
      try {
        this.settle.accept(rel);
        renamed = this.store.renameNote(rel, target, moved);
      } finally {
        if (!renamed && raw !== file.raw && this.store.write(rel, file.raw, moved)) this.settle.accept(rel);
      }
      if (!renamed) return;
      this.settle.forget(rel);
      this.settle.accept(target);
      this.db.db.prepare('UPDATE vault_notes SET rel_path = ?, folder = ? WHERE id = ?')
        .run(target, folderOfPath(target), note.id);
      filed = this.row(note.id)!;
      this.watcher?.sync();
      this.changedDomain(note.domain);
      // The stored hash is still the old text's, so this records the rewrite as an edit.
      if (raw !== file.raw) filed = this.ingest(target, { source: 'migration' }) ?? this.row(note.id)!;
      this.retargetLinks(note.domain, rel, target);
    });
    return filed;
  }

  private projectRows(where: string): VaultNoteRecord[] {
    return this.db.db.prepare(`SELECT * FROM vault_notes WHERE deleted_at IS NULL
      AND ${where} AND project_id IS NOT NULL AND rel_path IS NOT NULL ORDER BY domain, rel_path`)
      .all() as unknown as VaultNoteRecord[];
  }

  private fileRows(rows: VaultNoteRecord[]): { moved: number } {
    let moved = 0;
    for (const row of rows) {
      if (this.fileProjectNote(row).rel_path === row.rel_path) continue;
      this.emitUpdated(row.id, 'migration');
      moved++;
    }
    return { moved };
  }

  /** Safe to rerun after the initial index has settled, including after an interrupted migration. */
  public migrateProjectProposals(): { moved: number } {
    if (this.bootContext || this.detached()) return { moved: 0 };
    return this.fileRows(this.projectRows('is_proposal = 1'));
  }

  /**
   * What migrateProjectNotes would move, and what it cannot. Changes nothing.
   * A `domain` limits it to that domain's notes.
   */
  public previewProjectNotes(domain?: DomainName): {
    moves: ProjectNoteMove[]; blocked: Array<{ id: string; from: string; reason: string }>;
  } {
    if (this.bootContext || this.detached()) throw new VaultError(503, 'The vault is not ready');
    const moves: ProjectNoteMove[] = [];
    const blocked: Array<{ id: string; from: string; reason: string }> = [];
    const planned = new Set<string>();
    for (const note of this.projectRows('is_proposal = 0')) {
      const from = note.rel_path!;
      if ((domain && note.domain !== domain) || note.header_error || note.delete_pending ||
          !this.store.exists(from) || this.protected(note)) continue;
      const desired = this.projectDestination(note, from);
      if (desired === from) continue;
      let to = desired;
      for (let n = 1; this.occupied(to, note.id) || this.reported(to) || planned.has(to.toLowerCase()); n++) {
        to = numberedPath(desired, n);
      }
      const file = this.store.read(from);
      const reason = this.reported(desired) ? 'the destination has an unresolved sync conflict'
        : !file || file.sha !== note.disk_sha ? 'the file is still changing'
        : Buffer.byteLength(this.movedText(file.raw, from, to)) > MAX_NOTE_BYTES
          ? 'rewriting its links would pass the 1 MiB limit' : undefined;
      if (reason) blocked.push({ id: note.id, from, reason });
      else {
        planned.add(to.toLowerCase());
        moves.push({ id: note.id, from, to });
      }
    }
    return { moves, blocked };
  }

  /**
   * Files exactly the previewed moves the caller passes back, or a subset of them. Nothing moves if
   * any of them no longer matches. Run on request only; safe to rerun with a new preview.
   */
  public migrateProjectNotes(requested: unknown, domain?: DomainName): { moved: number; failed: string[] } {
    if (!Array.isArray(requested) || requested.some(move =>
      !move || [move.id, move.from, move.to].some(value => typeof value !== 'string'))) {
      throw new VaultError(400, 'Post the moves from the preview');
    }
    const current = new Map(this.previewProjectNotes(domain).moves.map(move => [move.id, move]));
    const moves = new Map((requested as ProjectNoteMove[]).map(move => [move.id, move]));
    const stale = [...moves.values()].filter(move => {
      const now = current.get(move.id);
      return !now || now.from !== move.from || now.to !== move.to;
    });
    if (stale.length) {
      throw new VaultError(409, `The vault changed since the preview (${stale.map(move => move.id).join(', ')}). Preview again.`);
    }
    let moved = 0;
    const failed: string[] = [];
    for (const move of moves.values()) {
      if (this.fileProjectNote(this.row(move.id)!, move.to).rel_path === move.to) {
        this.emitUpdated(move.id, 'migration');
        moved++;
      } else failed.push(move.id);
    }
    return { moved, failed };
  }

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
    if (wikiManaged(note)) throw new VaultError(403, 'Wiki pages cannot be moved');
    const rel = this.freeSibling(target);
    if (!this.store.move(note.rel_path, rel)) throw new VaultError(409, `${rel} already exists`);
    this.settle.accept(rel);
    this.db.db.prepare('UPDATE vault_notes SET rel_path = ?, folder = ? WHERE id = ?').run(rel, folderOfPath(rel), note.id);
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
      run('DELETE FROM wiki_replaced_pages WHERE note_id = ?');
      const page = n.project_id && wikiIdentity(n.id, n.project_id, n.domain);
      // An ADR number remains reserved after permanent deletion.
      if (n.is_proposal || n.author !== WIKI_CURATOR_ROLE || !page || !wikiAdrNumber(page.page)) {
        run('DELETE FROM vault_identity WHERE note_id = ?');
      }
      run('DELETE FROM vault_notes WHERE id = ?');
      removeNoteMemoryIndex(this.db, id);
    });
    for (const rel of assets) this.store.removeAttachment(rel);
    const trash = this.dropTrashCopies(n);
    this.changedDomain(domain);
    return { id, assets, trash };
  }

  /**
   * Permanently deletes what has been in Trash for more than 30 days. It goes through `purge`, so
   * items that cannot be purged by hand (a returned file, an unresolved conflict) stay in Trash.
   */
  public purgeExpiredTrash(): string[] {
    if (this.detached()) return [];
    const expired = this.db.db
      .prepare('SELECT id, domain FROM vault_notes WHERE deleted_at IS NOT NULL AND deleted_at < ?')
      .all(new Date(this.now() - TRASH_KEEP_MS).toISOString()) as unknown as Array<{ id: string; domain: DomainName }>;
    const done: string[] = [];
    for (const { id, domain } of expired) {
      try {
        this.purge(id, domain);
        done.push(id);
      } catch (err) {
        this.log(`Could not purge expired Trash item ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (done.length) this.log(`Purged ${done.length} item(s) that were in Trash for more than 30 days`);
    return done;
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
            parseNote(this.store.readTrashed(rel) ?? '').meta.id === wikiFileId(n))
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
    const desired = this.projectDestination(deleted, deleted.rel_path ?? original);
    if (deleted.returned_path && (desired === original || !isProjectFiledFolder(folderOfPath(desired)))) {
      return { relPath: original, original, renamed: false };
    }
    let relPath = desired;
    for (let n = 1; this.occupied(relPath, deleted.id); n++) relPath = numberedPath(desired, n);
    return { relPath, original, renamed: relPath !== original };
  }

  /** Read-only preview of `restore` for a deleted note of `domain`. */
  public restorePreview(id: string, domain: DomainName): { id: string; domain: DomainName; relPath: string; original: string; renamed: boolean } {
    const n = this.row(id);
    if (!n?.deleted_at || !n.rel_path) throw new VaultError(404, 'Deleted note not found');
    if (n.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    this.assertWikiRestorable(n);
    return { id, domain, ...this.restoreTarget(n) };
  }

  /** `sessionId` is linked only when none of the note's earlier sessions exists any more. */
  public restore(id: string, sessionId?: string, domain?: DomainName): NoteDetail {
    const deleted = this.row(id);
    if (domain && deleted && deleted.domain !== domain) throw new VaultError(403, 'Note belongs to another domain');
    if (deleted?.deleted_at && deleted.rel_path) {
      this.assertWikiRestorable(deleted);
      const rel = this.restoreTarget(deleted).relPath;
      if (deleted.returned_path) {
        const returned = deleted.returned_path;
        const file = this.store.read(returned);
        if (!this.settle.ready(returned) || !file || file.sha !== deleted.returned_sha ||
            this.reported(returned) || this.reported(rel)) throw new VaultError(409, 'Returned file changed');
        if (returned !== rel) {
          if (text(parseNote(file.raw).meta.id) !== id || !this.store.renameNote(returned, rel, file.sha))
            throw new VaultError(409, 'Returned file changed');
          this.settle.forget(returned);
          this.settle.accept(rel);
        }
        if (this.ingest(rel, { restoring: true })?.id !== id) throw new VaultError(409, 'Returned file changed');
      } else {
        const raw = deleted.is_proposal && deleted.trash_path && this.store.readTrashed(deleted.trash_path);
        const previous = raw && sha256(raw) === deleted.disk_sha ? parseNote(raw) : undefined;
        this.commit({ ...deleted, rel_path: rel, folder: folderOfPath(rel), disk_sha: null },
          'status', UI_AUTHOR, [], { previous });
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
    this.fileProjectNote(this.row(id)!);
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
  }, sessionDomain?: DomainName): VaultNoteRecord {
    const id = input.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    // Legacy saves cannot approve.
    if (input.status === 'approved') input = { ...input, status: undefined };
    const existing = this.row(id);
    if (!existing) {
      return this.create({
        id,
        title: input.title,
        markdown: input.markdown,
        folder: input.folder && isWikiFolder(input.folder) ? input.folder : safeSegment(input.folder || 'Notes', 'Notes'),
        domain: sessionDomain ?? input.domain ?? 'PERSONAL',
        isProposal: Boolean(input.isProposal),
        projectId: input.projectId,
        status: input.status,
        tags: input.tags,
      });
    }
    const note = this.current(id);
    if (sessionDomain) {
      if (!domainsCompatible(note.domain, sessionDomain)) throw new VaultError(404, 'Note not found');
      assertAgentWritable(note);
    }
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
        project_id: note.project_id ?? (note.is_proposal ? text(input.projectId) || null : null),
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
    const existed = Boolean(this.noteAtPath(rel));
    const note = this.store.exists(rel) ? this.ingest(rel, { sessionId }) : this.noteAtPath(rel);
    if (!note) return false;
    const kind: LinkKind = tool === 'write' && (!existed || note.version === 1) ? 'created' : 'edited';
    const added = this.link(note.id, sessionId, kind);
    // A restarted hub replays old transcript writes, so a note that already had its project is left
    // to ingest, which files it only when the file really changed.
    const linked = this.row(note.id)!;
    const filed = note.is_proposal || !note.project_id ? this.fileProjectNote(linked) : linked;
    if (added || filed.rel_path !== note.rel_path) this.emitUpdated(note.id, 'link');
    return true;
  }
}
