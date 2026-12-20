import { hubFetch } from '../api';

const presets = ['single', 'split-h', 'split-v', 'lead-stack', 'grid-2x2'] as const;
export type PtyPreset = typeof presets[number];
export type PtyDirection = 'row' | 'column';
export interface PtyLeaf { terminal: string; title?: string; weight?: number }
export interface PtySplit { type: PtyDirection; children: PtyNode[]; weight?: number }
export type PtyNode = PtyLeaf | PtySplit;
export interface PtySessionTab {
  id: string;
  name: string;
  preset: PtyPreset | 'custom';
  root: PtyNode;
}
export interface PtySession {
  id: string;
  name: string;
  slug: string;
  cwd: string;
  preset: PtyPreset;
  tabs: PtySessionTab[];
}

export interface PtyTerminal {
  address: string;
  name?: string | null;
  title?: string;
  cwd: string;
  state: string;
  status?: { state: string; msg?: string; title?: string; app?: string } | null;
  foreground?: { name?: string | null; pid?: number | null; argv?: string[] } | null;
  pid?: number | null;
}
export interface PtySnapshot {
  version: number;
  sessions: PtySession[];
  terminals: PtyTerminal[];
  // Set when a mutation created or moved an item.
  sessionId?: string;
  tabId?: string;
  address?: string;
}
export interface PtySize { cols: number; rows: number }
export interface PtyVersion { version: number }
export interface CreatePtySession { name: string; cwd?: string; size?: PtySize; preset?: PtyPreset }
export interface UpdatePtySession extends PtyVersion { name?: string; index?: number; preset?: PtyPreset }
export interface CreatePtyTab extends PtyVersion { name?: string; cwd?: string; size?: PtySize }
export interface UpdatePtyTab extends UpdatePtySession {
  sessionId?: string;
  root?: PtyNode;
  resize?: { path: number[]; weights: number[] };
}
// Omit beside and direction for + (reapply the tab preset).
export interface CreatePtyTerminal extends PtyVersion {
  beside?: string; direction?: PtyDirection; cwd?: string; size?: PtySize;
}
export interface UpdatePtyTerminal extends PtyVersion {
  title?: string; tabId?: string; sessionId?: string; beside?: string; direction?: PtyDirection;
}
export interface AdoptPtyTerminal extends PtyVersion { address: string }

const id = encodeURIComponent;
function request(path: string, method = 'GET', body?: object) {
  return hubFetch<PtySnapshot>(`/api/pty/${path}`, { method, body: JSON.stringify(body) });
}

// Mutations return the refreshed snapshot. Refresh on HubHttpError.code === 'pty_conflict'.
export const listPtySessions = () => request('sessions');
export const createPtySession = (body: CreatePtySession) => request('sessions', 'POST', body);
export const updatePtySession = (sid: string, body: UpdatePtySession) =>
  request('sessions/' + id(sid), 'PATCH', body);
export const deletePtySession = (sid: string, version: number) =>
  request('sessions/' + id(sid), 'DELETE', { version });
export const createPtyTab = (sid: string, body: CreatePtyTab) =>
  request('sessions/' + id(sid) + '/tabs', 'POST', body);
export const updatePtyTab = (tid: string, body: UpdatePtyTab) =>
  request('tabs/' + id(tid), 'PATCH', body);
export const deletePtyTab = (tid: string, version: number) =>
  request('tabs/' + id(tid), 'DELETE', { version });
export const createPtyTerminal = (tid: string, body: CreatePtyTerminal) =>
  request('tabs/' + id(tid) + '/terminals', 'POST', body);
export const updatePtyTerminal = (address: string, body: UpdatePtyTerminal) =>
  request('terminals/' + id(address), 'PATCH', body);
export const deletePtyTerminal = (address: string, version: number) =>
  request('terminals/' + id(address), 'DELETE', { version });
export const adoptPtyTerminal = (sid: string | null, body: AdoptPtyTerminal) =>
  request(sid ? 'sessions/' + id(sid) + '/adopt' : 'adopt', 'POST', body);

export function ptyWsPath(address: string) {
  return `/ws/pty/${id(address)}`;
}

// Explicit menu action only. A paste containing the detach byte is filtered on /ws/pty.
export function sendPtyCtrlBackslash(address: string) {
  return hubFetch<{ ok: true }>(`/api/pty/terminals/${id(address)}/keys`, {
    method: 'POST', body: JSON.stringify({ keys: 'ctrl+\\' }),
  });
}
