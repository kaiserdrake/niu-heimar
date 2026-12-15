import { hubFetch, readFileAsBase64 } from '../api';
import type { DomainName, ProposalStatus } from '../types';

export type NoteDomain = DomainName | 'UNASSIGNED';

export interface NoteSummary {
  id: string;
  relPath: string;
  folder: string;
  title: string;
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
}

export interface TreeNote extends NoteSummary {
  inSession: boolean;
  inProject: boolean;
}

export interface NoteTree {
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

async function writeNote(url: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown): Promise<NoteDetail> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { note?: NoteDetail; current?: NoteDetail; error?: string; notice?: string };
  if (res.status === 409 && data.current) throw new NoteConflictError(data.current);
  if (!res.ok || !data.note) throw new Error(data.error || `HTTP ${res.status}`);
  return data.notice ? { ...data.note, notice: data.notice } : data.note;
}

export const fetchNoteTree = (domain: DomainName, sessionId?: string) =>
  hubFetch<NoteTree>(`/api/vault/tree?${new URLSearchParams({ domain, ...(sessionId ? { sessionId } : {}) })}`);

export const searchNotes = (domain: DomainName, q: string, archived = false) =>
  hubFetch<{ ids: string[] }>(
    `/api/vault/search?${new URLSearchParams({ domain, q, ...(archived ? { archived: '1' } : {}) })}`
  ).then((r) => r.ids);

export interface NoteLineHit {
  id: string;
  line: number;
  snippet: string;
}

export const searchNoteLines = (domain: DomainName, q: string, archived = false) =>
  hubFetch<{ hits: NoteLineHit[] }>(
    `/api/vault/search?${new URLSearchParams({ domain, q, mode: 'lines', ...(archived ? { archived: '1' } : {}) })}`
  ).then((r) => r.hits);

export const fetchNote = (id: string) => hubFetch<{ note: NoteDetail }>(notePath(id)).then((r) => r.note);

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

export const saveNote = (
  id: string,
  base: Pick<NoteDetail, 'version' | 'markdown' | 'textHash'>,
  markdown: string,
  autosave = false
) => writeNote(notePath(id), 'PUT', {
  baseVersion: base.version, baseText: base.markdown, baseHash: base.textHash, markdown, autosave,
});

export const setNoteStatus = (id: string, baseVersion: number, status: ProposalStatus, baseHash?: string, feedback?: string) =>
  writeNote(`${notePath(id)}/status`, 'PATCH', { baseVersion, status, baseHash, ...(feedback ? { feedback } : {}) });

export const deleteRejectedProposal = (note: NoteSummary) =>
  hubFetch<{ trashPath: string }>(notePath(note.id), {
    method: 'DELETE',
    body: JSON.stringify({ domain: note.domain, baseVersion: note.version, baseHash: note.textHash }),
  });

export const archiveNote = (id: string, baseVersion: number) =>
  writeNote(`${notePath(id)}/archive`, 'POST', { baseVersion });

/** `sessionId` is linked only when none of the note's earlier sessions still exists. */
export const restoreNote = (id: string, sessionId?: string) =>
  writeNote(`${notePath(id)}/restore`, 'POST', { sessionId });

export const fetchRevisions = (id: string) =>
  hubFetch<{ revisions: NoteRevisionMeta[] }>(`${notePath(id)}/revisions`).then((r) => r.revisions);

export const fetchRevision = (id: string, version: string) =>
  hubFetch<{ version: number; markdown: string }>(`${notePath(id)}/revisions/${version}`);

export async function uploadImage(note: NoteSummary, file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Image exceeds 5 MB');
  const dataBase64 = await readFileAsBase64(file);
  return hubFetch<{ file: string; url: string; markdown: string }>('/api/vault/assets', {
    method: 'POST',
    body: JSON.stringify({ domain: note.domain, noteId: note.id, name: file.name, dataBase64 }),
  });
}
