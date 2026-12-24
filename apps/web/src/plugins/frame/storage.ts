// An installed plugin's preferences: in this browser, separated by plugin and domain.

import type { DomainName, Json } from '@9hub/plugin-sdk/v2';

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

const PREFIX = 'niu:pluginv2:';
const PURGED = 'niu:plugin-purged:';

function keysWithPrefix(storage: KeyValueStore, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) keys.push(key.slice(prefix.length));
  }
  return keys;
}

export function pluginStorage(pluginId: string, domain: DomainName, storage: KeyValueStore) {
  const prefix = PREFIX + pluginId + ':' + domain + ':';
  const get = (key: string): Json | undefined => {
    const raw = storage.getItem(prefix + key);
    if (raw !== null) try { return JSON.parse(raw) as Json; } catch { return undefined; }
  };
  return {
    get,
    set(key: string, value: Json) { storage.setItem(prefix + key, JSON.stringify(value)); },
    delete(key: string) { storage.removeItem(prefix + key); },
    keys: () => keysWithPrefix(storage, prefix),
    entries: () => new Map(keysWithPrefix(storage, prefix).map(key => [key, get(key)])),
  };
}

/** Deletes the preferences of removed plugins, once for each removal. */
export function applyPurges(purged: readonly { id: string; at: string }[], storage: KeyValueStore) {
  for (const { id, at } of purged) {
    if (storage.getItem(PURGED + id) === at) continue;
    const prefix = PREFIX + id + ':';
    for (const key of keysWithPrefix(storage, prefix)) storage.removeItem(prefix + key);
    storage.setItem(PURGED + id, at);
  }
}
