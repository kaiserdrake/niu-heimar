// Installed plugins (protocol v2): the hub API and one shared, live copy of the list.
// The contract is at the top of apps/hub/src/plugins/routes.ts; the types mirror store.ts.

import { useSyncExternalStore } from 'react';
import type { DomainName, PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import { hubFetch } from '../api';
import { applyPurges } from './frame/storage';

export type PluginSource =
  | { type: 'url'; url: string }
  | { type: 'folder'; path: string }
  | { type: 'link'; path: string };

export type SourceInput = { url: string } | { path: string; link?: boolean };

export interface PermissionChanges {
  /** "old → new". */
  name: string[];
  /** The new release address. */
  source: string[];
  capabilities: string[];
  network: string[];
  domains: string[];
  commands: string[];
  shortcuts: string[];
  imageActions: string[];
}

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  manifest: PluginManifestV2;
  source: PluginSource;
  /** False for a linked plugin. */
  pinned: boolean;
  fingerprint: string;
  archiveSha256?: string;
  files: number;
  unpackedBytes: number;
  enabled: boolean;
  enabledAt: number | null;
  domains: DomainName[];
  allowedInWork: boolean;
  status: 'ok' | 'broken';
  error?: string;
  /** Base address of the plugin's files for each domain it is currently on in. */
  assetBase: Partial<Record<DomainName, string>>;
  pending: {
    version: string;
    manifest: PluginManifestV2;
    source: PluginSource;
    fingerprint: string;
    archiveSha256?: string;
    files: number;
    unpackedBytes: number;
    changes: PermissionChanges;
  } | null;
  previous: { version: string; fingerprint: string } | null;
  installedAt: string;
  updatedAt: string;
}

export type PluginManagement =
  | { available: true }
  | { available: false; reason: 'pairing_disabled' | 'pairing_required' };

export interface InstalledList {
  plugins: InstalledPlugin[];
  purged: { id: string; at: string }[];
  management: PluginManagement;
}

export interface PluginStatePatch {
  enabled?: boolean;
  /** The full list of switches. 'WORK' also needs `allowedInWork`. */
  domains?: DomainName[];
  allowedInWork?: boolean;
  /** Required to enable: the fingerprint shown on the review screen. */
  fingerprint?: string;
}

export interface PluginUpdateResult {
  plugin: InstalledPlugin;
  applied: boolean;
  unchanged: boolean;
}

export interface InstalledState {
  plugins: InstalledPlugin[];
  management: PluginManagement | null;
  loaded: boolean;
  /** Why the last load failed. The previous list is kept. */
  error: string | null;
}

const BASE = '/api/plugins/installed';
const at = (id: string) => BASE + '/' + encodeURIComponent(id);

let state: InstalledState = { plugins: [], management: null, loaded: false, error: null };
const listeners = new Set<() => void>();
let generation = 0;

function set(next: InstalledState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Fetches the list again. Call on the hub's `plugins:changed` event and after a reconnect. */
export async function refreshInstalledPlugins(): Promise<void> {
  const request = ++generation;
  try {
    const list = await hubFetch<InstalledList>(BASE);
    if (request !== generation) return;
    // Before any frame can see the new list.
    applyPurges(list.purged, localStorage);
    set({ plugins: list.plugins, management: list.management, loaded: true, error: null });
  } catch (error) {
    if (request === generation)
      set({ ...state, error: error instanceof Error ? error.message : 'Could not load installed plugins.' });
  }
}

/** A change, followed by a reload of the list whether or not it worked. */
async function change<T>(url: string, method: string, body?: unknown): Promise<T> {
  try {
    return await hubFetch<T>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  } finally {
    await refreshInstalledPlugins();
  }
}

type One = { plugin: InstalledPlugin };
const plugin = (result: One) => result.plugin;

/** Every change needs a paired browser. Failures throw with the hub's message. */
export const installedPluginsApi = {
  get: (id: string) => hubFetch<One>(at(id)).then(plugin),
  /** The plugin is added switched off. */
  install: (source: SourceInput) => change<One>(BASE, 'POST', source).then(plugin),
  setState: (id: string, patch: PluginStatePatch) => change<One>(at(id), 'PATCH', patch).then(plugin),
  /** Without `source`, checks the one it came from. */
  update: (id: string, source?: { url: string } | { path: string }) =>
    change<PluginUpdateResult>(at(id) + '/update', 'POST', source ?? {}),
  approve: (id: string, fingerprint: string) =>
    change<One>(at(id) + '/approve', 'POST', { fingerprint }).then(plugin),
  discardPending: (id: string) => change<One>(at(id) + '/pending', 'DELETE').then(plugin),
  rollback: (id: string) => change<One>(at(id) + '/rollback', 'POST', {}).then(plugin),
  remove: (id: string, deletePreferences: boolean) =>
    change<{ ok: true }>(at(id), 'DELETE', { deletePreferences }).then(() => {}),
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('focus', reload);
    reload();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener('focus', reload);
  };
}
function reload() { void refreshInstalledPlugins(); }

export function useInstalledPlugins(): InstalledState {
  return useSyncExternalStore(subscribe, () => state);
}
