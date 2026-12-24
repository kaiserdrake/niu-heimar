// Terminal captures run in the hub, so they outlive panes, views and page reloads.
// This store mirrors which ones exist for the components that show them.
import { useEffect, useSyncExternalStore } from 'react';
import { hubFetch } from '../api';
import { copyTextToClipboard } from './clipboard';

export interface CaptureTarget {
  kind: 'hc' | 'shell';
  id: string;
}
export interface Capture extends CaptureTarget {
  state: 'recording' | 'ended';
  reason?: 'exited' | 'truncated' | 'lost';
  startedAt: number;
}
export interface CaptureResult {
  text: string;
  lines: number;
  truncated: boolean;
  skipped: boolean;
}
/** Captured text the browser would not put on the clipboard yet. */
export interface UncopiedCapture {
  key: number;
  text: string;
  lines: number;
}

export const CAPTURE_STOPPED = {
  exited: 'terminal exited',
  truncated: 'size limit reached',
  lost: 'lost the terminal',
} as const;

const POLL_MS = 3000;

/** The hub can capture this socket's terminal. Null for terminals that live only as long as the socket. */
export function captureTarget(wsPath: string): CaptureTarget | null {
  const match = /^\/ws\/(hc|pty|terminal)\/([^/?]+)$/.exec(wsPath);
  if (!match) return null;
  return { kind: match[1] === 'terminal' ? 'shell' : 'hc', id: decodeURIComponent(match[2]) };
}

export const captureKey = ({ kind, id }: CaptureTarget) => `${kind}:${id}`;

interface State {
  captures: Record<string, Capture>;
  busy: Record<string, 'starting' | 'ending' | undefined>;
  /** How many visible panes show each terminal. */
  watched: Record<string, number>;
  uncopied: UncopiedCapture[];
}

let state: State = { captures: {}, busy: {}, watched: {}, uncopied: [] };
const listeners = new Set<() => void>();
let timer: number | null = null;
/** Bumped by every start and end, so a slower status reply cannot undo them. */
let revision = 0;
let uncopiedKey = 0;

function update(next: Partial<State>) {
  state = { ...state, ...next };
  const polling = Object.keys(state.captures).length > 0;
  if (polling && timer === null) timer = window.setInterval(() => void refreshCaptures(), POLL_MS);
  if (!polling && timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useCaptureState = () => useSyncExternalStore(subscribe, () => state);

export async function refreshCaptures() {
  const asked = revision;
  try {
    const { captures } = await hubFetch<{ captures: Capture[] }>('/api/captures');
    if (asked !== revision) return;
    const next = Object.fromEntries(captures.map(c => [captureKey(c), c]));
    // Every pane reads this store, so leave it alone when nothing moved.
    if (JSON.stringify(next) !== JSON.stringify(state.captures)) update({ captures: next });
  } catch {
    // Keep what we know. The next poll or mount asks again.
  }
}

function setBusy(key: string, value: State['busy'][string]) {
  revision++;
  update({ busy: { ...state.busy, [key]: value } });
}

function forget(key: string) {
  const captures = { ...state.captures };
  delete captures[key];
  revision++;
  update({ captures });
}

const post = <T,>(url: string, { kind, id }: CaptureTarget) =>
  hubFetch<T>(url, { method: 'POST', body: JSON.stringify({ kind, id }) });

export async function startCapture(target: CaptureTarget) {
  const key = captureKey(target);
  if (state.busy[key]) return;
  setBusy(key, 'starting');
  try {
    const capture = await post<Capture>('/api/captures', target);
    revision++;
    update({ captures: { ...state.captures, [key]: capture } });
  } finally {
    setBusy(key, undefined);
  }
}

/** Null when an End for this terminal is already under way. */
export async function endCapture(target: CaptureTarget): Promise<CaptureResult | null> {
  const key = captureKey(target);
  if (state.busy[key]) return null;
  setBusy(key, 'ending');
  try {
    const result = await post<CaptureResult>('/api/captures/end', target);
    forget(key);
    return result;
  } catch (err) {
    await refreshCaptures();
    throw err;
  } finally {
    setBusy(key, undefined);
  }
}

export async function discardCapture(target: CaptureTarget) {
  await post('/api/captures/discard', target);
  forget(captureKey(target));
}

export function dropUncopied(key: number) {
  update({ uncopied: state.uncopied.filter(item => item.key !== key) });
}

type Notify = (message: string, kind?: 'info' | 'success' | 'error') => void;

/** Copies an ended capture and optionally sends it to ADE. */
export async function deliverCapture(result: CaptureResult, notify?: Notify, send?: (text: string) => void) {
  const { text, lines } = result;
  const warning = `${result.truncated ? '. Truncated at the size limit' : ''}${
    result.skipped ? '. Some output was lost because it printed too fast' : ''}`;
  if (!text) {
    notify?.(`Capture ended — no completed command output was recorded${warning}`, 'info');
    return;
  }
  send?.(text);
  const copied = await copyTextToClipboard(text);
  const count = `Captured ${lines} line${lines === 1 ? '' : 's'}`;
  if (copied) {
    notify?.(`${count} — ${send ? 'copied & sent to ADE' : 'copied to clipboard'}${warning}`, 'success');
    return;
  }
  // The hub has deleted its log, so hold on to the text until it is copied or dismissed.
  update({ uncopied: [...state.uncopied, { key: ++uncopiedKey, text, lines }] });
  notify?.(`${count}${send ? ' — sent to ADE' : ''}. The browser blocked the copy: use Copy at the bottom right${warning}`, 'error');
}

/** The capture of the terminal a pane shows. Asks the hub again whenever the pane appears. */
export function useCapture(target: CaptureTarget | null, visible: boolean) {
  const snapshot = useCaptureState();
  const key = target ? captureKey(target) : null;
  useEffect(() => {
    if (!key || !visible) return;
    update({ watched: { ...state.watched, [key]: (state.watched[key] ?? 0) + 1 } });
    void refreshCaptures();
    return () => update({ watched: { ...state.watched, [key]: (state.watched[key] ?? 1) - 1 } });
  }, [key, visible]);
  return {
    capture: key ? snapshot.captures[key] : undefined,
    busy: key ? snapshot.busy[key] : undefined,
  };
}
