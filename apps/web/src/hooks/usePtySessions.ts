import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { errorMessage, HubHttpError } from '../api';
import {
  adoptPtyTerminal,
  createPtySession,
  createPtyTab,
  createPtyTerminal,
  deletePtySession,
  deletePtyTab,
  deletePtyTerminal,
  listPtySessions,
  sendPtyCtrlBackslash,
  updatePtySession,
  updatePtyTab,
  updatePtyTerminal,
  type CreatePtySession,
  type PtyDirection,
  type PtyPreset,
  type PtySession,
  type PtySessionTab,
  type PtySize,
  type PtySnapshot,
  type PtyTerminal,
  type UpdatePtySession,
  type UpdatePtyTab,
  type UpdatePtyTerminal,
} from '../lib/ptyApi';
import { collectLeaves } from '../lib/ptyTree';

export interface PtyChangedPayload {
  version?: number;
}

type PtyChangedListener = (payload?: PtyChangedPayload) => void;
const ptyChangedListeners = new Set<PtyChangedListener>();

/**
 * Forward a `pty:changed` event (or a `/ws/events` reconnect) from `App.tsx`'s single
 * `useHubEvents` subscription to any mounted `usePtySessions` hook.
 */
export function emitPtyChanged(payload?: PtyChangedPayload): void {
  for (const listener of ptyChangedListeners) {
    listener(payload);
  }
}

function subscribePtyChanged(listener: PtyChangedListener): () => void {
  ptyChangedListeners.add(listener);
  return () => {
    ptyChangedListeners.delete(listener);
  };
}

interface PersistedPtyUiState {
  selectedSessionId: string | null;
  selectedTabId: string | null;
  focusedTerminal: string | null;
  /** The zoomed ("single" layout) pane of each tab, keyed by tab id. */
  zoomed: Record<string, string>;
}

function withZoom(zoomed: Record<string, string>, tabId: string, address: string | null): Record<string, string> {
  const next = { ...zoomed };
  if (address) next[tabId] = address;
  else delete next[tabId];
  return next;
}

const EMPTY_UI: PersistedPtyUiState = {
  selectedSessionId: null,
  selectedTabId: null,
  focusedTerminal: null,
  zoomed: {},
};

const uiStorageKey = 'niu:ptyUi';
const pidStorageKey = 'niu:ptyPids';

function readStoredPids(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(pidStorageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredPids(pids: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(pidStorageKey, JSON.stringify(pids));
  } catch {
    // Ignore storage quota errors
  }
}

function readPersistedUi(): PersistedPtyUiState {
  if (typeof window === 'undefined') return EMPTY_UI;
  try {
    const raw = window.localStorage.getItem(uiStorageKey);
    if (!raw) return EMPTY_UI;
    const parsed = JSON.parse(raw) as Partial<PersistedPtyUiState>;
    return {
      selectedSessionId: typeof parsed.selectedSessionId === 'string' ? parsed.selectedSessionId : null,
      selectedTabId: typeof parsed.selectedTabId === 'string' ? parsed.selectedTabId : null,
      focusedTerminal: typeof parsed.focusedTerminal === 'string' ? parsed.focusedTerminal : null,
      zoomed: Object.fromEntries(Object.entries(parsed.zoomed ?? {}).filter(([, address]) => typeof address === 'string')),
    };
  } catch {
    return EMPTY_UI;
  }
}

function writePersistedUi(ui: PersistedPtyUiState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(uiStorageKey, JSON.stringify(ui));
  } catch {
    // Ignore storage quota errors
  }
}

export interface UsePtySessionsOptions {
  /** Skip fetching when false. Defaults to true. */
  enabled?: boolean;
  /** A palette lookup needs only the initial snapshot. */
  live?: boolean;
  /**
   * Open a dedicated `/ws/events` subscription inside the hook. Leave false (default) when
   * `App.tsx` forwards `pty:changed` via `emitPtyChanged(payload)` from its shared socket.
   */
  subscribeHubEvents?: boolean;
  /** Toast notification callback for conflict refreshes and errors. */
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export interface PtySessionsState {
  version: number;
  sessions: PtySession[];
  terminals: PtyTerminal[];
  terminalsByAddress: Map<string, PtyTerminal>;
  loading: boolean;
  error: string | null;
  mutating: boolean;

  selectedSessionId: string | null;
  selectedTabId: string | null;
  focusedTerminal: string | null;
  zoomedTerminal: string | null;
  zoomedByTab: Record<string, string>;
  focusSeq: number;
  /** Terminal addresses whose PID changed on the same address (recovered after reboot/crash). */
  recoveredAddresses: ReadonlySet<string>;
  dismissRecovered: (address: string) => void;

  selectedSession: PtySession | null;
  selectedTab: PtySessionTab | null;

  selectSession: (sessionId: string) => void;
  selectTab: (tabId: string, sessionId?: string) => void;
  focusTerminal: (address: string, options?: { tabId?: string; sessionId?: string; bumpFocus?: boolean }) => void;
  setZoomedTerminal: (address: string | null) => void;
  toggleZoom: (address?: string | null) => void;

  refresh: () => Promise<PtySnapshot | null>;
  createSession: (input: CreatePtySession) => Promise<PtySnapshot | null>;
  updateSession: (sessionId: string, patch: Omit<UpdatePtySession, 'version'>) => Promise<PtySnapshot | null>;
  deleteSession: (sessionId: string, version: number) => Promise<PtySnapshot | null>;
  createTab: (sessionId: string, input?: { name?: string; cwd?: string; size?: PtySize }) => Promise<PtySnapshot | null>;
  updateTab: (tabId: string, patch: Omit<UpdatePtyTab, 'version'>) => Promise<PtySnapshot | null>;
  deleteTab: (tabId: string, version: number) => Promise<PtySnapshot | null>;
  createTerminal: (
    tabId: string,
    input?: { beside?: string; direction?: PtyDirection; cwd?: string; size?: PtySize }
  ) => Promise<PtySnapshot | null>;
  updateTerminal: (address: string, patch: Omit<UpdatePtyTerminal, 'version'>) => Promise<PtySnapshot | null>;
  deleteTerminal: (address: string, version: number) => Promise<PtySnapshot | null>;
  adoptTerminal: (sessionId: string | null, address: string) => Promise<PtySnapshot | null>;
  applyPreset: (tabId: string, preset: PtyPreset) => Promise<PtySnapshot | null>;
  resizeTab: (tabId: string, path: number[], weights: number[]) => Promise<PtySnapshot | null>;
  sendCtrlBackslash: (address: string) => Promise<boolean>;
}

/**
 * Shared state and mutations for the PTY page and sidebar.
 * Handles loading, `pty:changed` live updates, optimistic UI selection,
 * and automatic refresh on HTTP 409 (`pty_conflict`).
 */
export function usePtySessions(options: UsePtySessionsOptions = {}): PtySessionsState {
  const { enabled = true, live = true, subscribeHubEvents = false, onNotify } = options;

  const [snapshot, setSnapshot] = useState<PtySnapshot>({ version: 0, sessions: [], terminals: [] });
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);

  const [ui, setUi] = useState<PersistedPtyUiState>(() => readPersistedUi());
  const [focusSeq, setFocusSeq] = useState(0);
  const [recoveredAddresses, setRecoveredAddresses] = useState<Set<string>>(() => new Set());
  const [initialPids] = useState(readStoredPids);
  const storedPidsRef = useRef(initialPids);

  const versionRef = useRef(0);
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  // Each activation owns its requests, even across A → B → A switches.
  const scope = useMemo(() => ({ enabled, live }), [enabled, live]);
  const activeScope = useRef<typeof scope | null>(null);
  const isCurrent = useCallback(() => scope.enabled && activeScope.current === scope, [scope]);
  useLayoutEffect(() => {
    activeScope.current = scope;
    return () => { activeScope.current = null; };
  }, [scope]);

  const [loadedScope, setLoadedScope] = useState(scope);
  if (loadedScope !== scope) {
    setLoadedScope(scope);
    setLoading(enabled);
    setMutating(false);
  }
  useEffect(() => {
    writePersistedUi(ui);
  }, [ui]);

  const reconcileSelection = useCallback((next: PtySnapshot) => {
    setUi((prev) => {
      let nextSessionId = prev.selectedSessionId;
      let nextTabId = prev.selectedTabId;
      let nextFocused = prev.focusedTerminal;

      // Honour newly created targets returned by a mutation.
      if (next.sessionId && next.sessions.some((s) => s.id === next.sessionId)) {
        nextSessionId = next.sessionId;
      }
      const session =
        next.sessions.find((s) => s.id === nextSessionId) ??
        next.sessions[0] ??
        null;
      nextSessionId = session?.id ?? null;

      if (!session) {
        return {
          selectedSessionId: null,
          selectedTabId: null,
          focusedTerminal: null,
          zoomed: {},
        };
      }

      if (next.tabId && session.tabs.some((tab) => tab.id === next.tabId)) {
        nextTabId = next.tabId;
      }
      const tab =
        session.tabs.find((t) => t.id === nextTabId) ??
        session.tabs[0] ??
        null;
      nextTabId = tab?.id ?? null;

      const tabLeaves = tab ? collectLeaves(tab.root).map((l) => l.terminal) : [];
      if (next.address && tabLeaves.includes(next.address)) {
        nextFocused = next.address;
      } else if (!nextFocused || !tabLeaves.includes(nextFocused)) {
        nextFocused = tabLeaves[0] ?? null;
      }

      // Drop zooms whose pane left its tab, and unzoom a tab that gained a new pane so it shows.
      const kept = Object.entries(prev.zoomed).filter(([tabId, address]) => {
        const owner = next.sessions.flatMap((s) => s.tabs).find((t) => t.id === tabId);
        if (!owner || !collectLeaves(owner.root).some((l) => l.terminal === address)) return false;
        return !(tabId === nextTabId && next.address && next.address !== address && tabLeaves.includes(next.address));
      });
      const zoomed = kept.length === Object.keys(prev.zoomed).length ? prev.zoomed : Object.fromEntries(kept);

      if (
        nextSessionId === prev.selectedSessionId &&
        nextTabId === prev.selectedTabId &&
        nextFocused === prev.focusedTerminal &&
        zoomed === prev.zoomed
      ) {
        return prev;
      }
      return {
        selectedSessionId: nextSessionId,
        selectedTabId: nextTabId,
        focusedTerminal: nextFocused,
        zoomed,
      };
    });
  }, []);

  const applySnapshot = useCallback(
    (next: PtySnapshot, bumpFocus = false) => {
      // Phase 0 finding: recovered terminals keep their address but get a new PID (no explicit flag).
      const prevPids = storedPidsRef.current;
      const nextPids: Record<string, number> = {};
      const newlyRecovered: string[] = [];
      for (const term of next.terminals) {
        if (typeof term.pid === 'number' && Number.isFinite(term.pid) && term.pid > 0) {
          const prevPid = prevPids[term.address];
          if (prevPid !== undefined && prevPid !== term.pid) {
            newlyRecovered.push(term.address);
          }
          nextPids[term.address] = term.pid;
        } else if (prevPids[term.address] !== undefined) {
          nextPids[term.address] = prevPids[term.address];
        }
      }
      storedPidsRef.current = nextPids;
      writeStoredPids(nextPids);
      if (newlyRecovered.length > 0) {
        setRecoveredAddresses((prev) => {
          const updated = new Set(prev);
          for (const addr of newlyRecovered) updated.add(addr);
          return updated;
        });
      }

      versionRef.current = next.version;
      setSnapshot(next);
      setError(null);
      reconcileSelection(next);
      if (bumpFocus && next.address) {
        setFocusSeq((n) => n + 1);
      }
    },
    [reconcileSelection]
  );

  const dismissRecovered = useCallback((address: string) => {
    setRecoveredAddresses((prev) => {
      if (!prev.has(address)) return prev;
      const next = new Set(prev);
      next.delete(address);
      return next;
    });
  }, []);

  const refresh = useMemo(() => {
    // Share one trailing GET. A close check must start after the click, so it
    // cannot reuse a snapshot already being fetched when the user clicked.
    let current: Promise<PtySnapshot | null> | null = null;
    let trailing: Promise<PtySnapshot | null> | null = null;
    async function load(): Promise<PtySnapshot | null> {
      try {
        const snap = await listPtySessions();
        if (!isCurrent() || snap.version < versionRef.current) return null;
        applySnapshot(snap);
        return snap;
      } catch (err) {
        if (isCurrent()) setError(errorMessage(err));
        return null;
      } finally {
        current = null;
        if (isCurrent()) setLoading(false);
      }
    }
    return function refresh(): Promise<PtySnapshot | null> {
      if (!isCurrent()) return Promise.resolve(null);
      if (trailing) return trailing;
      if (!current) return (current = load());
      trailing = current.then(() => {
        trailing = null;
        return refresh();
      });
      return trailing;
    };
  }, [scope, isCurrent, applySnapshot]);

  // Initial load.
  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  // Fixed trailing window: a continuous event stream cannot postpone the timer.
  useEffect(() => {
    if (!enabled || !live) return;
    let timer: number | null = null;
    const unsubscribe = subscribePtyChanged(() => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void refresh();
      }, 120);
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [enabled, live, refresh]);

  // Optional standalone `/ws/events` subscription if caller isn't forwarding from App.tsx.
  useEffect(() => {
    if (!subscribeHubEvents || !enabled || !live) return;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let disposed = false;
    let hasConnected = false;
    let retryMs = 1000;

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);
      ws.onopen = () => {
        retryMs = 1000;
        if (hasConnected) emitPtyChanged();
        hasConnected = true;
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { event?: string; payload?: Record<string, unknown> };
          if (msg.event === 'pty:changed') {
            emitPtyChanged(msg.payload as PtyChangedPayload);
          }
        } catch {
          // Ignore malformed frames
        }
      };
      ws.onclose = () => {
        if (disposed) return;
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 10000);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [subscribeHubEvents, enabled, live]);

  const runMutation = useCallback(
    async (
      fn: (currentVersion: number) => Promise<PtySnapshot>,
      opts?: { bumpFocus?: boolean }
    ): Promise<PtySnapshot | null> => {
      if (!isCurrent()) return null;
      setMutating(true);
      try {
        const snap = await fn(versionRef.current);
        if (!isCurrent() || snap.version < versionRef.current) return null;
        applySnapshot(snap, opts?.bumpFocus);
        return snap;
      } catch (err) {
        if (!isCurrent()) return null;
        if (err instanceof HubHttpError && err.code === 'pty_conflict') {
          if (!(await refresh()) || !isCurrent()) return null;
          onNotifyRef.current?.('PTY layout changed elsewhere — refreshed', 'info');
          return null;
        }
        onNotifyRef.current?.(errorMessage(err), 'error');
        return null;
      } finally {
        if (isCurrent()) setMutating(false);
      }
    },
    [applySnapshot, refresh, isCurrent]
  );

  const terminalsByAddress = useMemo(
    () => new Map(snapshot.terminals.map((term) => [term.address, term])),
    [snapshot.terminals]
  );

  const selectedSession = useMemo(
    () => snapshot.sessions.find((s) => s.id === ui.selectedSessionId) ?? snapshot.sessions[0] ?? null,
    [snapshot.sessions, ui.selectedSessionId]
  );

  const selectedTab = useMemo(
    () => selectedSession?.tabs.find((t) => t.id === ui.selectedTabId) ?? selectedSession?.tabs[0] ?? null,
    [selectedSession, ui.selectedTabId]
  );

  const selectSession = useCallback(
    (sessionId: string) => {
      const target = snapshot.sessions.find((s) => s.id === sessionId);
      if (!target) return;
      const firstTab = target.tabs[0] ?? null;
      const firstLeaf = firstTab ? collectLeaves(firstTab.root)[0]?.terminal ?? null : null;
      setUi((prev) => ({
        ...prev,
        selectedSessionId: target.id,
        selectedTabId: firstTab?.id ?? null,
        focusedTerminal: (firstTab && prev.zoomed[firstTab.id]) || firstLeaf,
      }));
      if (firstLeaf) setFocusSeq((n) => n + 1);
    },
    [snapshot.sessions]
  );

  const selectTab = useCallback(
    (tabId: string, sessionId?: string) => {
      const session =
        (sessionId ? snapshot.sessions.find((s) => s.id === sessionId) : null) ??
        snapshot.sessions.find((s) => s.tabs.some((t) => t.id === tabId)) ??
        selectedSession;
      if (!session) return;
      const tab = session.tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const leaves = collectLeaves(tab.root).map((l) => l.terminal);
      setUi((prev) => ({
        ...prev,
        selectedSessionId: session.id,
        selectedTabId: tab.id,
        focusedTerminal: prev.zoomed[tab.id] ?? (prev.focusedTerminal && leaves.includes(prev.focusedTerminal)
          ? prev.focusedTerminal
          : leaves[0] ?? null),
      }));
      setFocusSeq((n) => n + 1);
    },
    [snapshot.sessions, selectedSession]
  );

  const focusTerminal = useCallback(
    (address: string, opts?: { tabId?: string; sessionId?: string; bumpFocus?: boolean }) => {
      setUi((prev) => {
        let nextSessionId = opts?.sessionId ?? prev.selectedSessionId;
        let nextTabId = opts?.tabId ?? prev.selectedTabId;

        if (!opts?.tabId || !opts?.sessionId) {
          for (const s of snapshot.sessions) {
            for (const tab of s.tabs) {
              if (collectLeaves(tab.root).some((l) => l.terminal === address)) {
                nextSessionId = s.id;
                nextTabId = tab.id;
                break;
              }
            }
          }
        }

        // Unzoom the target tab if the zoom would hide the terminal being focused.
        const hidden = nextTabId !== null && prev.zoomed[nextTabId] !== undefined && prev.zoomed[nextTabId] !== address;
        return {
          selectedSessionId: nextSessionId,
          selectedTabId: nextTabId,
          focusedTerminal: address,
          zoomed: hidden ? withZoom(prev.zoomed, nextTabId!, null) : prev.zoomed,
        };
      });
      if (opts?.bumpFocus !== false) {
        setFocusSeq((n) => n + 1);
      }
    },
    [snapshot.sessions]
  );

  const selectedTabId = selectedTab?.id ?? null;
  const zoomedTerminal = (selectedTabId && ui.zoomed[selectedTabId]) || null;

  const setZoomedTerminal = useCallback((address: string | null) => {
    if (!selectedTabId) return;
    setUi((prev) => ({ ...prev, zoomed: withZoom(prev.zoomed, selectedTabId, address) }));
    if (address) setFocusSeq((n) => n + 1);
  }, [selectedTabId]);

  const toggleZoom = useCallback(
    (address?: string | null) => {
      const target = address ?? ui.focusedTerminal ?? (selectedTab ? collectLeaves(selectedTab.root)[0]?.terminal ?? null : null);
      if (!target || !selectedTabId) return;
      setUi((prev) => ({
        ...prev,
        focusedTerminal: target,
        zoomed: withZoom(prev.zoomed, selectedTabId, prev.zoomed[selectedTabId] === target ? null : target),
      }));
      setFocusSeq((n) => n + 1);
    },
    [ui.focusedTerminal, selectedTab, selectedTabId]
  );

  const createSession = useCallback(
    (input: CreatePtySession) =>
      runMutation(() => createPtySession(input), { bumpFocus: true }),
    [runMutation]
  );

  const updateSession = useCallback(
    (sessionId: string, patch: Omit<UpdatePtySession, 'version'>) =>
      runMutation((version) => updatePtySession(sessionId, { ...patch, version })),
    [runMutation]
  );

  const deleteSession = useCallback(
    (sessionId: string, version: number) =>
      runMutation(() => deletePtySession(sessionId, version)),
    [runMutation]
  );

  const createTab = useCallback(
    (sessionId: string, input: { name?: string; cwd?: string; size?: PtySize } = {}) =>
      runMutation((version) => createPtyTab(sessionId, { ...input, version }), { bumpFocus: true }),
    [runMutation]
  );

  const updateTab = useCallback(
    (tabId: string, patch: Omit<UpdatePtyTab, 'version'>) =>
      runMutation((version) => updatePtyTab(tabId, { ...patch, version })),
    [runMutation]
  );

  const deleteTab = useCallback(
    (tabId: string, version: number) =>
      runMutation(() => deletePtyTab(tabId, version)),
    [runMutation]
  );

  const createTerminal = useCallback(
    (tabId: string, input: { beside?: string; direction?: PtyDirection; cwd?: string; size?: PtySize } = {}) =>
      runMutation((version) => createPtyTerminal(tabId, { ...input, version }), { bumpFocus: true }),
    [runMutation]
  );

  const updateTerminal = useCallback(
    (address: string, patch: Omit<UpdatePtyTerminal, 'version'>) =>
      runMutation((version) => updatePtyTerminal(address, { ...patch, version })),
    [runMutation]
  );

  const deleteTerminal = useCallback(
    (address: string, version: number) =>
      runMutation(() => deletePtyTerminal(address, version)),
    [runMutation]
  );

  const adoptTerminal = useCallback(
    (sessionId: string | null, address: string) =>
      runMutation((version) => adoptPtyTerminal(sessionId, { address, version }), { bumpFocus: true }),
    [runMutation]
  );

  const applyPreset = useCallback(
    async (tabId: string, preset: PtyPreset): Promise<PtySnapshot | null> => {
      if (preset === 'single') {
        const target =
          ui.focusedTerminal ??
          (selectedTab ? collectLeaves(selectedTab.root)[0]?.terminal ?? null : null);
        if (target) {
          setUi((prev) => ({ ...prev, focusedTerminal: target, zoomed: withZoom(prev.zoomed, tabId, target) }));
          setFocusSeq((n) => n + 1);
        }
        return null;
      }
      setUi((prev) => (prev.zoomed[tabId] ? { ...prev, zoomed: withZoom(prev.zoomed, tabId, null) } : prev));
      return runMutation((version) => updatePtyTab(tabId, { preset, version }));
    },
    [runMutation, ui.focusedTerminal, selectedTab]
  );

  const resizeTab = useCallback(
    (tabId: string, path: number[], weights: number[]) =>
      runMutation((version) => updatePtyTab(tabId, { resize: { path, weights }, version })),
    [runMutation]
  );

  const sendCtrlBackslash = useCallback(async (address: string): Promise<boolean> => {
    if (!isCurrent()) return false;
    try {
      await sendPtyCtrlBackslash(address);
      if (!isCurrent()) return false;
      onNotifyRef.current?.(`Sent Ctrl+\\ to ${address}`, 'info');
      return true;
    } catch (err) {
      if (isCurrent()) onNotifyRef.current?.(errorMessage(err), 'error');
      return false;
    }
  }, [isCurrent]);

  return {
    version: snapshot.version,
    sessions: snapshot.sessions,
    terminals: snapshot.terminals,
    terminalsByAddress,
    loading,
    error,
    mutating,
    selectedSessionId: selectedSession?.id ?? null,
    selectedTabId: selectedTab?.id ?? null,
    focusedTerminal: ui.focusedTerminal,
    zoomedTerminal,
    zoomedByTab: ui.zoomed,
    focusSeq,
    recoveredAddresses,
    dismissRecovered,
    selectedSession,
    selectedTab,
    selectSession,
    selectTab,
    focusTerminal,
    setZoomedTerminal,
    toggleZoom,
    refresh,
    createSession,
    updateSession,
    deleteSession,
    createTab,
    updateTab,
    deleteTab,
    createTerminal,
    updateTerminal,
    deleteTerminal,
    adoptTerminal,
    applyPreset,
    resizeTab,
    sendCtrlBackslash,
  };
}
