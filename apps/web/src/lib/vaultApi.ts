import { hubFetch } from '../api';
import type { DomainName, ProposalStatus } from '../types';

export type NoteDomain = DomainName | 'UNASSIGNED';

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
  /** Body without frontmatter. */
  markdown: string;
  tags: string[];
  projectId: string | null;
  sessionIds: string[];
}

export interface NoteTree {
  session: NoteSummary[];
  project: NoteSummary[];
  all: NoteSummary[];
  archived: NoteSummary[];
}

export interface NoteRevisionMeta {
  version: number;
  source: 'disk' | 'ui' | 'couch' | 'migration';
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
  const data = (await res.json().catch(() => ({}))) as { note?: NoteDetail; current?: NoteDetail; error?: string };
  if (res.status === 409 && data.current) throw new NoteConflictError(data.current);
  if (!res.ok || !data.note) throw new Error(data.error || `HTTP ${res.status}`);
  return data.note;
}

export const fetchNoteTree = (domain: DomainName, sessionId?: string) =>
  hubFetch<NoteTree>(`/api/vault/tree?${new URLSearchParams({ domain, ...(sessionId ? { sessionId } : {}) })}`);

export const searchNotes = (domain: DomainName, q: string, archived = false) =>
  hubFetch<{ ids: string[] }>(
    `/api/vault/search?${new URLSearchParams({ domain, q, ...(archived ? { archived: '1' } : {}) })}`
  ).then((r) => r.ids);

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

export const saveNote = (id: string, baseVersion: number, markdown: string) =>
  writeNote(notePath(id), 'PUT', { baseVersion, markdown });

export const setNoteStatus = (id: string, baseVersion: number, status: ProposalStatus) =>
  writeNote(`${notePath(id)}/status`, 'PATCH', { baseVersion, status });

export const archiveNote = (id: string, baseVersion: number) =>
  writeNote(`${notePath(id)}/archive`, 'POST', { baseVersion });

/** `sessionId` is linked only when none of the note's earlier sessions still exists. */
export const restoreNote = (id: string, sessionId?: string) =>
  writeNote(`${notePath(id)}/restore`, 'POST', { sessionId });

export const fetchRevisions = (id: string) =>
  hubFetch<{ revisions: NoteRevisionMeta[] }>(`${notePath(id)}/revisions`).then((r) => r.revisions);

export const fetchRevision = (id: string, version: number) =>
  hubFetch<{ version: number; markdown: string }>(`${notePath(id)}/revisions/${version}`);
