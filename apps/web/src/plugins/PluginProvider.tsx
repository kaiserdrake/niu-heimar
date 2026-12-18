import { createContext, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DomainName, PluginHost, PluginImage, PromptAttachmentInput } from '@9hub/plugin-sdk';
import { hubFetch } from '../api';
import { createHost, type HostState } from './hostApi';
import { clearPluginCardsForPlugin } from './pluginCards';
import { clearPluginWindowsForPlugin } from './pluginWindows';
import { matchesShortcut, mergePlugins, slashCommands } from './registry';
import { guardPlugin, PluginBoundary, PluginFailure } from './PluginBoundary';
import type { AddPlugin, PluginConfig, PluginRow, PluginState, RegisteredPanel } from './types';

type Dialog = { id: string; owner: symbol; render: () => ReactNode };

export function usePluginRuntime(
  state: HostState,
  preferred?: string,
  onAttachToPrompt?: (input: PromptAttachmentInput) => void,
) {
  const [config, setConfig] = useState<PluginConfig | null>(null);
  const [slot, setSlot] = useState<Dialog | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const generation = useRef(0);
  const domain = state.session?.domain ?? null;
  const rows = useMemo(() => config ? mergePlugins(config, domain) : [], [config, domain]);
  const active = rows.filter(r => r.active);
  const prevActiveIdsRef = useRef<Set<string>>(new Set());
  const live = useRef({ state, active, rows, onAttachToPrompt });
  live.current = { state, active, rows, onAttachToPrompt };

  async function refresh() {
    const request = ++generation.current;
    const data = await hubFetch<PluginConfig>('/api/plugins');
    if (request === generation.current) setConfig(data);
  }
  useEffect(() => {
    const load = () => void refresh().catch(() => live.current.state.notify('Could not load plugins.', 'error'));
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  async function mutate(method: string, id?: string, body?: PluginState | AddPlugin) {
    const updated = await hubFetch<PluginConfig>('/api/plugins' + (id ? '/' + encodeURIComponent(id) : ''), {
      method, body: JSON.stringify(body ?? {}),
    });
    // All mutation routes return the full registry. Discard older in-flight reads.
    ++generation.current;
    setConfig(updated);
  }
  const patch = (id: string, value: PluginState) => mutate('PATCH', id, value);
  const setEnabled = (id: string, enabled: boolean) => {
    if (!enabled) {
      clearPluginCardsForPlugin(id);
      clearPluginWindowsForPlugin(id);
    }
    return patch(id, { enabled });
  };
  const setDomains = (id: string, domains: DomainName[]) => patch(id, { domains, allowedInWork: domains.includes('WORK') });
  const setSiteStorage = (id: string, allowSiteStorage: boolean) => patch(id, { allowSiteStorage });
  const add = (form: AddPlugin) => mutate('POST', undefined, form);
  const remove = (id: string) => {
    clearPluginCardsForPlugin(id);
    clearPluginWindowsForPlugin(id);
    return mutate('DELETE', id);
  };
  const disable = (id: string) => void setEnabled(id, false).catch(() => state.notify('Could not disable plugin.', 'error'));

  const dialog = active.some(r => r.manifest.id === slot?.id) ? slot : null;
  const failed = active.find(r => r.manifest.id === failure);
  useEffect(() => {
    if (!dialog && slot) setSlot(null);
    if (!failed && failure) setFailure(null);
  }, [dialog, slot, failed, failure]);

  useEffect(() => {
    const nextActiveIds = new Set(active.map(r => r.manifest.id));
    for (const id of prevActiveIdsRef.current) {
      if (!nextActiveIds.has(id)) {
        clearPluginCardsForPlugin(id, domain ?? undefined);
        clearPluginWindowsForPlugin(id, domain ?? undefined);
      }
    }
    prevActiveIdsRef.current = nextActiveIds;
  }, [active, domain]);

  useEffect(() => {
    return () => {
      for (const row of live.current.rows) {
        clearPluginCardsForPlugin(row.manifest.id);
        clearPluginWindowsForPlugin(row.manifest.id);
      }
    };
  }, []);

  function hostFor(row: PluginRow, target?: string, removed?: (id: string) => void): PluginHost {
    const { id } = row.manifest;
    const owner = Symbol(id);
    const host = createHost(row.manifest, () => {
      const { state: s, active: currentActive, onAttachToPrompt: attach } = live.current;
      const withCallbacks: HostState = {
        ...s,
        theme: {
          ...s.theme,
          fontFamily: s.theme.fontFamily,
          tokens: { ...s.theme.tokens },
        },
        attachToPrompt: attach ?? s.attachToPrompt,
      };
      return currentActive.some(r => r.manifest.id === id) ? withCallbacks : { ...withCallbacks, session: null };
    }, {
      openDialog: render => { if (host.session()) setSlot({ id, owner, render }); },
      closeDialog: () => setSlot(prev => prev?.owner === owner ? null : prev),
    }, target ?? preferred);
    return { ...host, get theme() { return host.theme; },
      async deleteAttachment(id) { await host.deleteAttachment(id); removed?.(id); } };
  }
  function invoke(row: PluginRow, run: () => void | Promise<void>) {
    const now = live.current.state.session;
    if (!now || now.id !== state.session?.id || now.domain !== domain || !live.current.active.includes(row)) return;
    void guardPlugin(run, () => setFailure(row.manifest.id));
  }
  const commands = active.flatMap(row => (row.manifest.commands ?? []).map(cmd => ({
    id: 'plugin:' + row.manifest.id + ':' + cmd.id, label: cmd.slash ?? cmd.title,
    desc: cmd.title + (cmd.shortcut ? ' (' + cmd.shortcut + ')' : ''),
    slash: cmd.slash, aliases: cmd.aliases, shortcut: cmd.shortcut,
    run: () => invoke(row, () => cmd.run({ host: hostFor(row) })),
  })));
  const shortcuts = commands.filter(cmd => cmd.shortcut);
  function dispatch(e: KeyboardEvent, blocked: () => boolean) {
    const command = shortcuts.find(cmd => matchesShortcut(e, cmd.shortcut!));
    if (!command || blocked()) return false;
    e.preventDefault();
    e.stopPropagation();
    command.run();
    return true;
  }
  const imageActions = active.flatMap(row => (row.manifest.imageActions ?? []).map(action => ({
    id: row.manifest.id + ':' + action.id, label: action.label,
    run: (image: PluginImage, target?: string, removed?: (id: string) => void) =>
      invoke(row, () => action.run({ host: hostFor(row, target, removed), image })),
  })));
  const panels: RegisteredPanel[] = active.flatMap(row => (row.manifest.panels ?? []).map(panel => ({
    id: row.manifest.id + ':' + panel.id, title: panel.title, row, panel,
  })));
  return { rows, refresh, add, remove, patch, setEnabled, setDomains, setSiteStorage, disable, hostFor,
    commands, shortcuts, imageActions, panels, dialog, dispatch, failed, reset: () => setFailure(null) };
}

type Runtime = ReturnType<typeof usePluginRuntime>;
const Context = createContext<Runtime | null>(null);
export function usePlugins() {
  const value = useContext(Context);
  if (!value) throw new Error('Missing PluginProvider');
  return value;
}
export function useShortcuts() { return usePlugins().shortcuts; }
export function useImageActions() { return usePlugins().imageActions; }
export function useSlashCommands(prefix = '') {
  return slashCommands(usePlugins().commands, prefix).map(cmd => ({ ...cmd, id: cmd.id + ':' + cmd.label }));
}

function RenderDialog({ render }: Dialog) { return <>{render()}</>; }

export function PluginProvider({ runtime, children }: { runtime: Runtime; children: ReactNode }) {
  const { dialog, failed, disable, reset } = runtime;
  const row = runtime.rows.find(r => r.manifest.id === dialog?.id);
  return <Context.Provider value={runtime}>
    {children}
    {dialog && row && <PluginBoundary key={dialog.id} name={row.manifest.name} disable={() => disable(dialog.id)}>
      <Suspense fallback={null}><RenderDialog {...dialog} /></Suspense>
    </PluginBoundary>}
    {failed && <PluginFailure name={failed.manifest.name} reload={reset} disable={() => disable(failed.manifest.id)} />}
  </Context.Provider>;
}
