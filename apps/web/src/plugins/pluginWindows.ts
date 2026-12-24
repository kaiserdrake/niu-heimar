import { useMemo, useSyncExternalStore } from 'react';
import type {
  DomainName,
  PluginWindowHeaderPatch,
  PluginWindowOptions,
} from '@9hub/plugin-sdk';
import type { Payload } from '@9hub/plugin-sdk/v2';

export interface PluginWindowOwner {
  pluginId: string;
  sessionId: string;
  domain: DomainName;
}

/** What only a window of an installed plugin (protocol v2) carries: it is drawn around a surface frame. */
export interface InstalledWindowInfo {
  pluginName: string;
  surfaceId: string;
  data?: Payload;
}

export interface PluginWindowRecord {
  key: string;
  pluginId: string;
  windowId: string;
  sessionId: string;
  domain: DomainName;
  options: PluginWindowOptions;
  minimized: boolean;
  focused: boolean;
  focusSeq: number;
  minimizeSeq: number;
  openedAt: number;
  installed?: InstalledWindowInfo;
}

export interface PluginWindowFilter {
  sessionId?: string;
  domain?: DomainName;
  pluginIds?: ReadonlySet<string>;
}

export function pluginWindowKey(pluginId: string, windowId: string, sessionId: string): string {
  return `${pluginId}:${windowId}:${sessionId}`;
}

let windows: PluginWindowRecord[] = [];
const listeners = new Set<() => void>();

function setWindows(next: PluginWindowRecord[]): void {
  windows = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PluginWindowRecord[] {
  return windows;
}

function notifyState(record: PluginWindowRecord, open: boolean): void {
  record.options.onStateChange?.({
    open,
    minimized: open ? record.minimized : false,
    focused: open ? record.focused : false,
  });
}

export function openPluginWindow(
  owner: PluginWindowOwner,
  options: PluginWindowOptions,
  installed?: InstalledWindowInfo,
): PluginWindowRecord {
  const key = pluginWindowKey(owner.pluginId, options.id, owner.sessionId);
  const existingIdx = windows.findIndex((w) => w.key === key);

  if (existingIdx !== -1) {
    const existing = windows[existingIdx];
    const minimized = options.minimized ?? false;
    const focused = !minimized;
    const updated: PluginWindowRecord = {
      ...existing,
      options: { ...options },
      installed,
      minimized,
      focused,
      focusSeq: focused ? existing.focusSeq + 1 : existing.focusSeq,
    };
    const next = windows.map((w, i) =>
      i === existingIdx ? updated : focused && w.focused ? { ...w, focused: false } : w,
    );
    setWindows(next);
    notifyState(updated, true);
    return updated;
  }

  const minimized = Boolean(options.minimized);
  const focused = !minimized;
  const record: PluginWindowRecord = {
    key,
    pluginId: owner.pluginId,
    windowId: options.id,
    sessionId: owner.sessionId,
    domain: owner.domain,
    options: { ...options },
    minimized,
    focused,
    focusSeq: focused ? 1 : 0,
    minimizeSeq: 0,
    openedAt: Date.now(),
    installed,
  };

  const next = focused
    ? [...windows.map((w) => (w.focused ? { ...w, focused: false } : w)), record]
    : [...windows, record];
  setWindows(next);
  notifyState(record, true);
  return record;
}

export function updatePluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
  patch: PluginWindowHeaderPatch,
): PluginWindowRecord | null {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const idx = windows.findIndex((w) => w.key === key);
  if (idx === -1) return null;

  const existing = windows[idx];
  const updated: PluginWindowRecord = {
    ...existing,
    options: { ...existing.options, ...patch, id: existing.windowId },
  };
  const next = [...windows];
  next[idx] = updated;
  setWindows(next);
  return updated;
}

/** Changes the header and data of an installed plugin's window. A header field set to undefined is cleared. */
export function updateInstalledPluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
  patch: PluginWindowHeaderPatch & { data?: Payload },
): PluginWindowRecord | null {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const existing = windows.find((w) => w.key === key);
  if (!existing?.installed) return null;

  const { data, ...header } = patch;
  const updated: PluginWindowRecord = {
    ...existing,
    // A window cannot lose its title.
    options: { ...existing.options, ...header, title: header.title ?? existing.options.title },
    installed: 'data' in patch ? { ...existing.installed, data } : existing.installed,
  };
  setWindows(windows.map((w) => (w.key === key ? updated : w)));
  return updated;
}

/**
 * Records that the user is inside a window, without moving the keyboard: `focusPluginWindow` would
 * take it back from the window's frame.
 */
export function markPluginWindowFocused(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
): void {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const existing = windows.find((w) => w.key === key);
  if (!existing || existing.focused || existing.minimized) return;
  setWindows(windows.map((w) => (w.key === key ? { ...w, focused: true } : w.focused ? { ...w, focused: false } : w)));
  notifyState({ ...existing, focused: true }, true);
}

export function focusPluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
): PluginWindowRecord | null {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const idx = windows.findIndex((w) => w.key === key);
  if (idx === -1) return null;

  const existing = windows[idx];
  const updated: PluginWindowRecord = {
    ...existing,
    minimized: false,
    focused: true,
    focusSeq: existing.focusSeq + 1,
  };
  const next = windows.map((w, i) =>
    i === idx ? updated : w.focused ? { ...w, focused: false } : w,
  );
  setWindows(next);
  notifyState(updated, true);
  return updated;
}

export function minimizePluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
): PluginWindowRecord | null {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const idx = windows.findIndex((w) => w.key === key);
  if (idx === -1) return null;

  const existing = windows[idx];
  const updated: PluginWindowRecord = {
    ...existing,
    minimized: true,
    focused: false,
    minimizeSeq: existing.minimizeSeq + 1,
  };
  const next = [...windows];
  next[idx] = updated;
  setWindows(next);
  notifyState(updated, true);
  return updated;
}

export function restorePluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
): PluginWindowRecord | null {
  return focusPluginWindow(owner, windowId);
}

export function closePluginWindow(
  owner: Pick<PluginWindowOwner, 'pluginId' | 'sessionId'>,
  windowId: string,
): boolean {
  const key = pluginWindowKey(owner.pluginId, windowId, owner.sessionId);
  const existing = windows.find((w) => w.key === key);
  if (!existing) return false;

  setWindows(windows.filter((w) => w.key !== key));
  notifyState(existing, false);
  return true;
}

/** Asks every visible plugin window in the specified session (and domain) to minimize. */
export function requestMinimizeVisiblePluginWindows(scope?: {
  sessionId?: string;
  domain?: DomainName;
}): boolean {
  const sessionId = scope?.sessionId?.trim();
  if (!sessionId) return false;
  const domain = scope?.domain;
  const targets = windows.filter(
    (w) =>
      !w.minimized &&
      w.sessionId === sessionId &&
      (domain === undefined || w.domain === domain),
  );
  if (targets.length === 0) return false;

  const targetKeys = new Set(targets.map((w) => w.key));
  const next = windows.map((w) =>
    targetKeys.has(w.key)
      ? { ...w, minimized: true, focused: false, minimizeSeq: w.minimizeSeq + 1 }
      : w,
  );
  setWindows(next);
  for (const w of next) {
    if (targetKeys.has(w.key)) notifyState(w, true);
  }
  return true;
}

/** Cleanup when a session is archived or deleted. */
export function clearSessionPluginWindows(sessionId: string): void {
  const removed = windows.filter((w) => w.sessionId === sessionId);
  if (removed.length === 0) return;
  setWindows(windows.filter((w) => w.sessionId !== sessionId));
  for (const w of removed) notifyState(w, false);
}

/** Cleanup when a plugin is disabled (globally or in a specific domain). */
export function clearPluginWindowsForPlugin(pluginId: string, domain?: DomainName): void {
  const matches = (w: PluginWindowRecord) =>
    domain !== undefined ? w.pluginId === pluginId && w.domain === domain : w.pluginId === pluginId;
  const removed = windows.filter(matches);
  if (removed.length === 0) return;
  setWindows(windows.filter((w) => !matches(w)));
  for (const w of removed) notifyState(w, false);
}

function filterWindows(
  list: PluginWindowRecord[],
  filter?: PluginWindowFilter,
): PluginWindowRecord[] {
  if (!filter) return list;
  return list.filter((w) => {
    if (filter.sessionId !== undefined && w.sessionId !== filter.sessionId) return false;
    if (filter.domain !== undefined && w.domain !== filter.domain) return false;
    if (filter.pluginIds !== undefined && !filter.pluginIds.has(w.pluginId)) return false;
    return true;
  });
}

export function getPluginWindows(filter?: PluginWindowFilter): PluginWindowRecord[] {
  return filterWindows(windows, filter);
}

export function usePluginWindows(filter?: PluginWindowFilter): PluginWindowRecord[] {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  const sessionId = filter?.sessionId;
  const domain = filter?.domain;
  const pluginIds = filter?.pluginIds;
  return useMemo(
    () => filterWindows(all, { sessionId, domain, pluginIds }),
    [all, sessionId, domain, pluginIds],
  );
}
