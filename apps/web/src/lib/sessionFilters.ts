import { useState } from 'react';

const store = new Map<string, unknown>();

/**
 * State that survives unmounting for the rest of the app session (in memory only), kept per
 * `scope` and session id. A different session id yields that session's own value.
 */
export function useSessionFilter<T>(scope: string, sessionId: string | undefined, initial: T): [T, (next: T) => void] {
  const key = `${scope}\n${sessionId ?? ''}`;
  const [state, setState] = useState<{ key: string; value: T }>(() => ({
    key,
    value: store.has(key) ? (store.get(key) as T) : initial,
  }));
  let value = state.value;
  if (state.key !== key) {
    value = store.has(key) ? (store.get(key) as T) : initial;
    setState({ key, value });
  }
  const set = (next: T) => {
    store.set(key, next);
    setState({ key, value: next });
  };
  return [value, set];
}
