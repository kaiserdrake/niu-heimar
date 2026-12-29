import { useSyncExternalStore } from 'react';

const store = new Map<string, unknown>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * State that survives unmounting for the rest of the app session (in memory only), kept per
 * `scope` and session id and shared by every mounted user of it. A different session id yields
 * that session's own value. `initial` must be a primitive or a stable reference.
 */
export function useSessionFilter<T>(scope: string, sessionId: string | undefined, initial: T): [T, (next: T) => void] {
  const key = `${scope}\n${sessionId ?? ''}`;
  const value = useSyncExternalStore(subscribe, () => (store.has(key) ? (store.get(key) as T) : initial));
  const set = (next: T) => {
    store.set(key, next);
    for (const listener of listeners) listener();
  };
  return [value, set];
}
