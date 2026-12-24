// Optional React helpers. React is bundled by the plugin, at whatever version it likes.

import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Hub, PluginClient } from './client.js';
import type { HostEvents, HostEventName } from './protocol.js';
import type { FrameContext, Json, Payload } from './types.js';

const Context = createContext<PluginClient | null>(null);

export function PluginClientProvider({ client, children }: { client: PluginClient; children?: ReactNode }) {
  return createElement(Context.Provider, { value: client }, children);
}

export function useHub(): PluginClient {
  const client = useContext(Context);
  if (!client) throw new Error('Missing PluginClientProvider');
  return client;
}

/** Calls the latest `listener` for every event of this kind. */
export function useHubEvent<E extends HostEventName>(event: E, listener: (data: HostEvents[E], hub: Hub) => void) {
  const client = useHub();
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => client.on(event, (data, hub) => latest.current(data, hub)), [client, event]);
}

function useClientValue<T>(event: HostEventName, read: (client: PluginClient) => T): T {
  const client = useHub();
  const subscribe = useCallback((changed: () => void) => client.on(event, changed), [client, event]);
  const snapshot = () => read(client);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Session, agents, skills and theme, kept current. */
export function useHubContext(): FrameContext {
  return useClientValue('context', client => client.context);
}

export function useSurfaceData<T extends Payload = Payload>(): T | undefined {
  return useClientValue('surface.data', client => client.data as T | undefined);
}

/**
 * One stored value, shared with the plugin's other frames. `set` updates at once and then saves;
 * a failed save is reported through `error`.
 */
export function useStorage<T>(key: string, initial: T) {
  const client = useHub();
  const domain = useHubContext().session?.domain;
  const [state, setState] = useState<{ value: T; loading: boolean; error?: Error }>({ value: initial, loading: true });
  const fallback = useRef(initial);
  const revision = useRef(0);
  const load = useCallback(() => {
    const request = ++revision.current;
    client.storage.get<T>(key).then(
      value => {
        if (request === revision.current) setState({ value: value === undefined ? fallback.current : value, loading: false });
      },
      error => {
        if (request === revision.current) setState(s => ({ ...s, loading: false, error }));
      },
    );
  }, [client, key]);
  // Another domain has its own values.
  useEffect(() => {
    setState({ value: fallback.current, loading: true });
    load();
    return () => { ++revision.current; };
  }, [load, domain]);
  useHubEvent('storage.changed', ({ keys }) => { if (keys.includes(key)) load(); });
  const set = useCallback((value: T) => {
    ++revision.current;
    setState({ value, loading: false });
    client.storage.set(key, value).catch(error => setState(s => ({ ...s, error })));
  }, [client, key]);
  return [state.value, set, { loading: state.loading, error: state.error }] as const;
}

/** State that survives the frame being reloaded when its card collapses or moves. */
export function useViewState<T extends Json>(initial: T) {
  const client = useHub();
  const [value, setValue] = useState<T>(() => (client.viewState as T | undefined) ?? initial);
  const set = useCallback((next: T) => {
    setValue(next);
    client.setViewState(next).catch(error => console.error(error));
  }, [client]);
  return [value, set] as const;
}
