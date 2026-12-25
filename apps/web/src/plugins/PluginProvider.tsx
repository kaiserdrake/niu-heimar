import { createContext, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CommandInvocation, DomainName, PluginHost, PluginImage, PromptAttachmentInput,
} from '@9hub/plugin-sdk';
import { hubFetch } from '../api';
import type { ChatAttachment } from '../types';
import { createBrowserFrames } from './frame/browser';
import { cancelStaleQuestions } from './frame/confirm';
import { HostDialogs } from './frame/HostDialogs';
import { installedRows, type InstalledRow } from './frame/rows';
import { createHost, type HostState } from './hostApi';
import { clearPluginCardsForPlugin, useReplyCardSettling } from './pluginCards';
import { clearPluginWindowsForPlugin } from './pluginWindows';
import {
  ownedCommands, pluginSlashCommand, skillCommandNames, skillHiddenLabels, type CommandRun,
} from './hostCommands';
import { useInstalledPlugins } from './installedApi';
import { isUnlocked, subscribeLock } from '../lib/pinLock';
import type { ThemeTokens } from '../theme';
import { matchesShortcut, mergePlugins } from './registry';
import { guardPlugin, isStaleBuild, PluginBoundary, PluginFailure } from './PluginBoundary';
import type { PluginConfig, PluginRow, PluginState, RegisteredPanel } from './types';

type Dialog = { id: string; owner: symbol; render: () => ReactNode };

export function usePluginRuntime(
  state: HostState,
  preferred?: string,
  onAttachToPrompt?: (input: PromptAttachmentInput) => void,
) {
  useReplyCardSettling(state.agents);
  const [config, setConfig] = useState<PluginConfig | null>(null);
  const [slot, setSlot] = useState<Dialog | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const staleBuild = useRef(false);
  const generation = useRef(0);
  const domain = state.session?.domain ?? null;
  const rows = useMemo(() => config ? mergePlugins(config, domain) : [], [config, domain]);
  const active = rows.filter(r => r.active);
  const installedState = useInstalledPlugins();
  const installed = useMemo(
    () => installedRows(installedState.plugins, rows, domain), [installedState.plugins, rows, domain]);
  const [frames] = useState(createBrowserFrames);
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
  async function patch(id: string, body: PluginState) {
    const updated = await hubFetch<PluginConfig>('/api/plugins/' + encodeURIComponent(id), {
      method: 'PATCH', body: JSON.stringify(body),
    });
    // Discard older in-flight reads.
    ++generation.current;
    setConfig(updated);
  }
  const setEnabled = (id: string, enabled: boolean) => {
    if (!enabled) {
      clearPluginCardsForPlugin(id);
      clearPluginWindowsForPlugin(id);
    }
    return patch(id, { enabled });
  };
  const setDomains = (id: string, domains: DomainName[]) => patch(id, { domains, allowedInWork: domains.includes('WORK') });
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
  function invoke(row: PluginRow, run: () => void | Promise<void>): CommandRun {
    const now = live.current.state.session;
    if (!now || now.id !== state.session?.id || now.domain !== domain || !live.current.active.includes(row)) return false;
    let ok = true;
    return guardPlugin(run, error => { ok = false; staleBuild.current = isStaleBuild(error); setFailure(row.manifest.id); }).then(() => ok);
  }
  /** A command of an installed plugin runs in its background frame. */
  function invokeInstalled({ plugin }: InstalledRow, commandId: string, invocation: CommandInvocation): CommandRun {
    const now = live.current.state.session;
    if (!now || now.id !== state.session?.id || now.domain !== domain) return false;
    const run = frames.runCommand(plugin.id, commandId, invocation);
    if (!run) return false;
    return run.then(() => true, error => {
      live.current.state.notify(plugin.name + ': ' + (error instanceof Error ? error.message : 'Failed'), 'error');
      return false;
    });
  }
  const running = installed.filter(row => row.active);
  const declared = [
    ...active.flatMap(row => (row.manifest.commands ?? []).map(cmd =>
      pluginSlashCommand(row.manifest, cmd, invocation =>
        invoke(row, () => cmd.run({ host: hostFor(row), invocation }))))),
    ...running.flatMap(row => (row.plugin.manifest.commands ?? []).map(cmd =>
      pluginSlashCommand(row.plugin.manifest, cmd, invocation => invokeInstalled(row, cmd.id, invocation)))),
  ];
  const skillNames = skillCommandNames(state.skills, domain);
  /** What the prompt bars and palette match against. */
  const commands = ownedCommands(declared, skillNames);
  /** Names a plugin lost to skills in this domain, for the Plugins page. */
  const skillConflicts = (row: PluginRow) => skillHiddenLabels(row.manifest.commands ?? [], skillNames);
  // A skill takes a name, never a shortcut.
  const shortcuts = declared.filter(cmd => cmd.shortcut);

  // Only replaces what frames are checked against, so it is current before any child mounts a frame.
  frames.update({
    host: state,
    attachToPrompt: onAttachToPrompt && (({ text, attachments, targetHerdrId, focusPrompt }) =>
      onAttachToPrompt({ text, attachments, targetHerdrId, focusPrompt })),
    send: state.send,
    preferred,
    installed: installedState.plugins,
    loaded: installedState.loaded,
    active: new Map(running.map(row => [row.plugin.id, row.plugin])),
    shortcuts: shortcuts.map(cmd => cmd.shortcut!),
  });
  useEffect(() => {
    frames.reconcile();
    cancelStaleQuestions();
  });
  useEffect(() => {
    const apply = () => {
      frames.setLocked(!isUnlocked());
      cancelStaleQuestions();
    };
    apply();
    const unsubscribe = subscribeLock(apply);
    return () => {
      unsubscribe();
      frames.dispose();
    };
  }, [frames]);
  function dispatch(e: KeyboardEvent, blocked: () => boolean) {
    const command = shortcuts.find(cmd => matchesShortcut(e, cmd.shortcut!));
    if (!command || blocked()) return false;
    e.preventDefault();
    e.stopPropagation();
    command.run({ source: 'shortcut', label: command.slash, rawArgs: '', args: [] });
    return true;
  }
  type Removed = (id: string) => void;
  const imageActions = [
    ...active.flatMap(row => (row.manifest.imageActions ?? []).map(action => ({
      id: row.manifest.id + ':' + action.id, label: action.label, pluginName: row.manifest.name,
      run: (image: PluginImage, target?: string, removed?: Removed, _record?: ChatAttachment) =>
        invoke(row, () => action.run({ host: hostFor(row, target, removed), image })),
    }))),
    ...running.flatMap(({ plugin }) => (plugin.manifest.imageActions ?? []).map(action => ({
      id: plugin.id + ':' + action.id, label: action.label, pluginName: plugin.name,
      run: (image: PluginImage, target?: string, removed?: Removed, record?: ChatAttachment): CommandRun => {
        const run = record && image.file && frames.runImageAction(
          plugin.id, action.id, { file: image.file, name: image.name, record }, target, removed);
        if (!run) return false;
        return run.then(() => true, error => {
          live.current.state.notify(plugin.name + ': ' + (error instanceof Error ? error.message : 'Failed'), 'error');
          return false;
        });
      },
    }))),
  ];
  const panels: RegisteredPanel[] = [];
  for (const row of active) {
    for (const panel of row.manifest.panels ?? []) {
      if (panel.type !== 'component') continue;
      panels.push({
        id: row.manifest.id + ':' + panel.id, title: panel.title, row,
        panel: { type: 'react', render: panel.render },
      });
    }
  }
  for (const { plugin } of running) {
    for (const surface of plugin.manifest.surfaces ?? []) {
      if (surface.type !== 'panel') continue;
      panels.push({
        id: plugin.id + ':' + surface.id, title: surface.title ?? plugin.name,
        pluginId: plugin.id, pluginName: plugin.name, surfaceId: surface.id,
      });
    }
  }
  return { rows, refresh, patch, setEnabled, setDomains, disable, hostFor,
    commands, skillConflicts, shortcuts, imageActions, panels, dialog, dispatch, failed, reset: () => staleBuild.current ? window.location.reload() : setFailure(null),
    installed, frames, domain, theme: state.theme, skills: state.skills };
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
export function usePluginCommands() { return usePlugins().commands; }

function RenderDialog({ render }: Dialog) { return <>{render()}</>; }

export function PluginProvider({ runtime, children }: { runtime: Runtime; children: ReactNode }) {
  const { dialog, failed, disable, reset } = runtime;
  const row = runtime.rows.find(r => r.manifest.id === dialog?.id);
  return <Context.Provider value={runtime}>
    {children}
    {dialog && row && <PluginBoundary key={dialog.id} name={row.manifest.name} disable={() => disable(dialog.id)}>
      <Suspense fallback={null}><RenderDialog {...dialog} /></Suspense>
    </PluginBoundary>}
    <HostDialogs t={runtime.theme.tokens as ThemeTokens} />
    {failed && <PluginFailure name={failed.manifest.name} reload={reset} disable={() => disable(failed.manifest.id)} />}
  </Context.Provider>;
}
