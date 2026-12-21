import { hubFetch, readFileAsBase64 } from '../api';
import type { DomainName, ProposalStatus } from '../types';

export type NoteDomain = DomainName | 'UNASSIGNED';

export type MemoryType = 'adr' | 'module' | 'gotcha' | 'invariant' | 'spec';
export type MemoryStatus = 'active' | 'needs_review' | 'superseded';
export type NoteStaleness = { stale: boolean | 'unknown'; commitsBehind: number | null };

export interface NoteSummary {
  memoryType?: MemoryType | null;
  memoryStatus?: MemoryStatus | null;
  paths?: string[];
  summary?: string;
  sourceCommit?: string | null;
  id: string;
  relPath: string;
  folder: string;
  title: string;
  aliases?: string[];
  headerError?: string;
  /** An active session is linked, so there is someone to act on an approval. */
  hasSession: boolean;
  textHash?: string;
  isProposal: boolean;
  domain: NoteDomain;
  status: ProposalStatus;
  version: number;
  autosaveStamp?: string | null;
  author: string;
  updatedAt: string;
  conflict: boolean;
  syncRunning?: boolean;
  statusWarning?: boolean;
  archived: boolean;
}

export interface NoteDetail extends NoteSummary {
  /** Body without frontmatter. */
  markdown: string;
  tags: string[];
  projectId: string | null;
  sessionIds: string[];
  /** Set on the reply to an approval: whether a session was told to continue. */
  notice?: string;
  targetSessionId?: string;
}

export interface TreeNote extends NoteSummary {
  inSession: boolean;
  inProject: boolean;
}

/** A tombstone. The scope fields are absent when talking to an older hub, which reads as "unknown". */
export interface DeletedNote {
  id: string;
  title: string;
  relPath: string;
  cameBack: boolean;
  /** Deletion time (ms); absent on an older hub. */
  deletedAt?: number | null;
  projectId?: string | null;
  inSession?: boolean;
  inProject?: boolean;
  isProposal?: boolean;
  status?: string;
  /** The domain whose tree listed it (set when trees are merged); every action sends this one. */
  domain?: DomainName;
}

export interface NoteTree {
  syncRunning?: boolean;
  /** `sourceDomain` is set when trees are merged. */
  pendingDeletes?: Array<NoteSummary & { sourceDomain?: DomainName }>;
  deleted?: DeletedNote[];
  notes: TreeNote[];
  archived: TreeNote[];
  folders: string[];
}

const folderPath = '/api/vault/folders';

export const createFolder = (domain: DomainName, folder: string) =>
  hubFetch<{ folder: string }>(folderPath, { method: 'POST', body: JSON.stringify({ domain, folder }) });

export const renameFolder = (domain: DomainName, from: string, to: string) =>
  hubFetch<{ folder: string }>(folderPath, { method: 'PATCH', body: JSON.stringify({ domain, from, to }) });

export const deleteFolder = (domain: DomainName, folder: string) =>
  hubFetch<{ ok: true }>(folderPath, { method: 'DELETE', body: JSON.stringify({ domain, folder }) });

export const moveNote = (note: NoteSummary, folder: string, domain: DomainName) =>
  hubFetch<NoteDetail>(`${notePath(note.id)}/move`, {
    method: 'PATCH',
    body: JSON.stringify({
      folder,
      baseVersion: note.version,
      domain: note.domain === 'UNASSIGNED' ? domain : undefined,
    }),
  });

export interface NoteRevisionMeta {
  version: number;
  autosaveStamp?: string | null;
  source: 'autosave' | 'status' | 'disk' | 'ui' | 'couch' | 'migration';
  author: string;
  createdAt: string;
}

export class NoteConflictError extends Error {
  constructor(public readonly current: NoteDetail) {
    super('This note changed since you opened it.');
  }
}

const notePath = (id: string) => `/api/vault/notes/${encodeURIComponent(id)}`;

/**
 * Read URL for a note. A request carrying `sessionId` is checked by the hub against that session's
 * domain (WORK gets 403 for foreign notes), so reads on behalf of a session should always pass it.
 */
/**
 * The session id to attach to a request for something in `domain`. Only a WORK session acting on WORK sends
 * it (the hub then refuses foreign notes). Anything else sends none: PERSONAL and EXTRAS deliberately browse
 * each other, and a PERSONAL/EXTRAS session viewing WORK would be answered 400 'Session domain mismatch'.
 * `activeDomain` is the domain of the session the request is made for; it defaults to `domain`.
 */
export const readSession = (domain: DomainName, sessionId?: string, activeDomain: DomainName = domain) =>
  domain === 'WORK' && activeDomain === 'WORK' && sessionId ? sessionId : undefined;

export const noteReadUrl = (id: string, sessionId?: string, suffix = '') =>
  `${notePath(id)}${suffix}${sessionId ? `?${new URLSearchParams({ sessionId })}` : ''}`;

async function writeNote(url: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown): Promise<NoteDetail> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { note?: NoteDetail; current?: NoteDetail; error?: string; notice?: string; targetSessionId?: string };
  if (res.status === 409 && data.current) throw new NoteConflictError(data.current);
  if (!res.ok || !data.note) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    ...data.note,
    ...(data.notice !== undefined && { notice: data.notice }),
    ...(data.targetSessionId !== undefined && { targetSessionId: data.targetSessionId }),
  };
}

export const fetchNoteTree = (domain: DomainName, sessionId?: string) =>
  hubFetch<NoteTree>(`/api/vault/tree?${new URLSearchParams({ domain, ...(sessionId ? { sessionId } : {}) })}`);

export async function fetchMemoryStaleness(
  domain: DomainName, projectId: string, sessionId?: string,
): Promise<Record<string, NoteStaleness>> {
  const query = new URLSearchParams({ domain, projectId, ...(sessionId ? { sessionId } : {}) });
  try {
    const result = await hubFetch<{ staleness: Record<string, NoteStaleness> }>(`/api/vault/memory/staleness?${query}`);
    return result.staleness ?? {};
  } catch {
    // Older or unavailable hubs should never block reading notes.
    return {};
  }
}

export interface WikiJobNotice {
  id: string;
  projectId: string | null;
  state: 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'skipped';
  attempts: number;
  reason: string | null;
  availableAt: number;
  finishedAt: number | null;
  partial: boolean;
  /** Queued behind a failed or paused job of the same project. */
  blocked?: boolean;
}

const wikiJobsPath = '/api/vault/wiki/jobs';
const wikiJobListeners = new Set<() => void>();

export function publishWikiJobsChanged() {
  for (const listener of wikiJobListeners) listener();
}

export function subscribeWikiJobs(listener: () => void) {
  wikiJobListeners.add(listener);
  return () => { wikiJobListeners.delete(listener); };
}

export const fetchWikiJobs = (domain: DomainName, projectId: string, sessionId?: string, signal?: AbortSignal) =>
  hubFetch<{ jobs: WikiJobNotice[] }>(
    `${wikiJobsPath}?${new URLSearchParams({ domain, projectId, ...(sessionId ? { sessionId } : {}) })}`,
    { signal, cache: 'no-store' },
  ).then(result => result.jobs);

export const fetchWikiLog = (domain: DomainName, projectId: string, sessionId?: string, signal?: AbortSignal) =>
  hubFetch<{ lines: Array<{ at: number; text: string }> }>(
    `${wikiJobsPath}/log?${new URLSearchParams({ domain, projectId, ...(sessionId ? { sessionId } : {}) })}`,
    { signal, cache: 'no-store' },
  ).then(result => result.lines);

export const changeWikiJob = (domain: DomainName, id: string, action: 'retry' | 'dismiss', sessionId?: string) =>
  hubFetch<{ ok: true }>(`${wikiJobsPath}/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ domain, sessionId, action }),
  }).then(publishWikiJobsChanged);

export const queueWikiUpdate = (domain: DomainName, projectId: string, sessionId?: string) =>
  hubFetch<{ ok: true }>(`/api/vault/wiki/projects/${encodeURIComponent(projectId)}/update`, {
    method: 'POST', body: JSON.stringify({ domain, sessionId }),
  }).then(publishWikiJobsChanged);

export interface NoteGraphEntry {
  id: string;
  version: number;
  tags: string[];
  links: string[];
}

export const fetchNoteGraph = (domain: DomainName, sessionId?: string, signal?: AbortSignal) =>
  hubFetch<{ notes: NoteGraphEntry[] }>(
    `/api/vault/graph?${new URLSearchParams({ domain, ...(sessionId ? { sessionId } : {}) })}`,
    { signal, cache: 'no-store' }
  ).then((result) => result.notes);

export const searchNotes = (domain: DomainName, q: string, archived = false, sessionId?: string) =>
  hubFetch<{ ids: string[] }>(
    `/api/vault/search?${new URLSearchParams({ domain, q, ...(archived ? { archived: '1' } : {}), ...(sessionId ? { sessionId } : {}) })}`
  ).then((r) => r.ids);

export interface NoteLineHit {
  id: string;
  line: number;
  snippet: string;
}

export const searchNoteLines = (domain: DomainName, q: string, archived = false, sessionId?: string) =>
  hubFetch<{ hits: NoteLineHit[] }>(
    `/api/vault/search?${new URLSearchParams({ domain, q, mode: 'lines', ...(archived ? { archived: '1' } : {}), ...(sessionId ? { sessionId } : {}) })}`
  ).then((r) => r.hits);

export const fetchNote = (id: string, sessionId?: string) =>
  hubFetch<{ note: NoteDetail }>(noteReadUrl(id, sessionId)).then((r) => r.note);

export const createNote = (input: {
  title: string;
  folder: string;
  domain: DomainName;
  isProposal: boolean;
  sessionId?: string;
  projectId?: string;
}) =>
  hubFetch<{ note: NoteDetail }>('/api/vault/notes', { method: 'POST', body: JSON.stringify(input) }).then(
    (r) => r.note
  );

export async function uploadNoteFile(input: {
  domain: DomainName;
  folder: string;
  file: File;
  sessionId?: string;
  projectId?: string;
}): Promise<NoteDetail> {
  const { file } = input;
  if (file.size > 5 * 1024 * 1024) throw new Error('File exceeds 5 MB');
  if (!/\.(md|markdown|txt)$/i.test(file.name)) {
    throw new Error('Only Markdown (.md, .markdown) and text (.txt) files are supported');
  }
  const content = await file.text();
  const r = await hubFetch<{ note: NoteDetail }>('/api/vault/notes/upload', {
    method: 'POST',
    body: JSON.stringify({
      domain: input.domain,
      folder: input.folder,
      fileName: input.file.name,
      content,
      sessionId: input.sessionId,
      projectId: input.projectId,
    }),
  });
  return r.note;
}

export const saveNote = (
  id: string,
  base: Pick<NoteDetail, 'version' | 'markdown' | 'textHash'>,
  markdown: string,
  autosave = false
) => writeNote(notePath(id), 'PUT', {
  baseVersion: base.version, baseText: base.markdown, baseHash: base.textHash, markdown, autosave,
});

export const setNoteStatus = (note: NoteSummary, status: ProposalStatus, feedback?: string, targetSessionId?: string) => {
  const body = { baseVersion: note.version, status, baseHash: note.textHash, feedback };
  return note.isProposal
    ? writeNote(`${notePath(note.id)}/decision`, 'POST', { ...body, targetSessionId })
    : writeNote(`${notePath(note.id)}/status`, 'PATCH', body);
};

/** Moves any live note to the vault trash (restorable from Trash). */
/** `sessionId`: pass `readSession(...)`, so a WORK request is checked against its session's domain. */
export const deleteNoteToTrash = (note: NoteSummary, sessionId?: string) =>
  hubFetch<{ trashPath: string }>(notePath(note.id), {
    method: 'DELETE',
    body: JSON.stringify({ domain: note.domain, baseVersion: note.version, baseHash: note.textHash, sessionId }),
  });

/** Permanently removes a note that is in Trash. The hub refuses live notes and other domains. */
export const purgeNote = (id: string, domain: DomainName, sessionId?: string) =>
  hubFetch<{ id: string; assets: string[]; trash: 'removed' | 'none' | 'left' }>(
    `${notePath(id)}/purge`, { method: 'POST', body: JSON.stringify({ domain, sessionId }) }
  );

/** Like `purgeNote`, but keeps the HTTP status so a bulk run can tell a refusal (409) from a 403. */
export async function purgeNoteChecked(
  id: string, domain: DomainName, sessionId?: string
): Promise<'purged' | 'skipped' | 'forbidden' | { outcome: 'failed'; error: string }> {
  try {
    const res = await fetch(`${notePath(id)}/purge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain, sessionId }),
    });
    if (res.ok) return 'purged';
    if (res.status === 403) return 'forbidden';
    if (res.status === 409) return 'skipped';
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { outcome: 'failed', error: body.error || `HTTP ${res.status}` };
  } catch (err) {
    return { outcome: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}

export const confirmDeletes = (domain: DomainName, ids: string[]) =>
  hubFetch('/api/vault/confirm-deletes', { method: 'POST', body: JSON.stringify({ domain, ids }) });

export const dismissReturn = (domain: DomainName, id: string) =>
  hubFetch(notePath(id) + '/dismiss-return', { method: 'POST', body: JSON.stringify({ domain }) });

export const archiveNote = (id: string, baseVersion: number) =>
  writeNote(`${notePath(id)}/archive`, 'POST', { baseVersion });

/** `sessionId` is linked only when none of the note's earlier sessions still exists. */
export const restoreNote = (id: string, sessionId?: string, domain?: DomainName) =>
  writeNote(`${notePath(id)}/restore`, 'POST', { sessionId, domain });

/** Where `restoreNote` will put a deleted note: the hub applies the same rule, so this is what happens. */
export interface RestorePreview { id: string; domain: DomainName; relPath: string; original: string; renamed: boolean }
export const fetchRestorePreview = (id: string, domain: DomainName, sessionId?: string) =>
  hubFetch<RestorePreview>(`${notePath(id)}/restore-preview?${new URLSearchParams({ domain, ...(sessionId ? { sessionId } : {}) })}`);

export const fetchRevisions = (id: string, sessionId?: string) =>
  hubFetch<{ revisions: NoteRevisionMeta[] }>(noteReadUrl(id, sessionId, '/revisions')).then((r) => r.revisions);

export const fetchRevision = (id: string, version: string, sessionId?: string) =>
  hubFetch<{ version: number; markdown: string }>(noteReadUrl(id, sessionId, `/revisions/${version}`));

export async function uploadImage(note: NoteSummary, file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Image exceeds 5 MB');
  const dataBase64 = await readFileAsBase64(file);
  return hubFetch<{ file: string; url: string; markdown: string }>('/api/vault/assets', {
    method: 'POST',
    body: JSON.stringify({ domain: note.domain, noteId: note.id, name: file.name, dataBase64 }),
  });
}
