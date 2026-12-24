// All frames of installed plugins: one hidden background frame per plugin, started on first use,
// and one frame per visible card or settings page. State is read live on every message.

import {
  APP_SHORTCUTS, createByteBudget, createRateLimiter, LIMITS, LOCK_SHORTCUTS, pressMatches, type ByteBudget,
  type CommandInvocation, type DomainName, type FrameAddress, type FrameContext, type GatedEvent,
  type Json, type Payload, type PluginManifestV2, type RateLimiter, type SessionRef, type ShortcutPress,
  type SurfaceType, type WindowState,
} from '@9hub/plugin-sdk/v2';
import type { ChatAttachment } from '../../types';
import { domainSkills, pluginTheme, sessionAgents, type HostState } from '../hostApi';
import type { InstalledPlugin } from '../installedApi';
import { getPluginCards, removePluginCard } from '../pluginCards';
import { closePluginWindow, getPluginWindows } from '../pluginWindows';
import { createCardOps, type CardOps } from './cards';
import { openFrame, type PluginFrame, type StopReason } from './channel';
import { createFocusGuard, MIN_FRAME_PX } from './focus';
import { createHostHandlers, type HostServices, type PromptAttach } from './handlers';
import { createWindowOps } from './windows';

export interface ManagerEnv {
  window: Window;
  document: Document;
  services: Omit<HostServices, 'notify' | 'attachToPrompt' | 'sendToAgent'>;
  noteActivity(): void;
  lockNow(): void;
  /** Gives 9hub a shortcut that was pressed inside a frame. */
  pressShortcut(press: ShortcutPress, from: Element): void;
}

export interface ManagerState {
  host: Omit<HostState, 'attachToPrompt' | 'send'>;
  attachToPrompt?: (input: PromptAttach) => void;
  /** Sends a message the user has confirmed. */
  send?: HostState['send'];
  /** The agent to list first. */
  preferred?: string;
  installed: readonly InstalledPlugin[];
  loaded: boolean;
  /** Plugins that may run in the current session's domain. */
  active: ReadonlyMap<string, InstalledPlugin>;
  /** Shortcuts of enabled plugin commands, forwarded along with 9hub's own. */
  shortcuts: readonly string[];
}

export interface SurfaceSpec {
  pluginId: string;
  surfaceId: string;
  type: SurfaceType;
  /** Card id, window id, or the surface id for panels and settings. */
  instance: string;
  container: HTMLElement;
  data?: Payload;
  /** Keeps the surface in this session, e.g. a window. Without it, in the current one. */
  session?: SessionRef;
  onHeight?: (height: number) => void;
  onStopped?: (reason: StopReason) => void;
  /** The user moved into the frame; the page sees no click or focus event for that. */
  onFocus?: () => void;
  /** Whether the frame has the keyboard, so that 9hub can show which one does. */
  onKeyboard?: (has: boolean) => void;
}

export interface SurfaceHandle {
  setData(data: Payload | undefined): void;
  setVisible(visible: boolean): void;
  close(): void;
}

interface Frame {
  pluginId: string;
  manifest: PluginManifestV2;
  domain: DomainName;
  base: string;
  fingerprint: string;
  address: FrameAddress;
  /** The session a surface was opened in; undefined for the background, which follows the current one. */
  bound: SessionRef | null | undefined;
  data?: Payload;
  sent?: string;
  handle: PluginFrame;
  onStopped: (reason: StopReason) => void;
  onHeight?: (height: number) => void;
  onFocus?: () => void;
  onKeyboard?: (has: boolean) => void;
  closeGuard?: boolean;
  /** Requests the user started that the frame has not answered. */
  running: number;
}

const same = (a: SessionRef | null | undefined, b: SessionRef | null | undefined) =>
  a?.id === b?.id && a?.domain === b?.domain;
const copy = (session: SessionRef): SessionRef => ({ id: session.id, domain: session.domain });

export function createFrameManager(env: ManagerEnv) {
  let state: ManagerState | undefined;
  const frames = new Set<Frame>();
  const limiters = new Map<string, RateLimiter>();
  const cards = new Map<string, CardOps>();
  /** Attachments each plugin may use, by plugin and session. `created`: the plugin uploaded it itself. */
  type Grant = { record: ChatAttachment; removed?: (id: string) => void; created: boolean };
  const grants = new Map<string, Map<string, Grant>>();
  const uploads = new Map<string, ByteBudget>();
  const viewStates = new Map<string, Json>();
  let hidden: HTMLElement | undefined;
  let locked = false;
  let dragging = false;
  let listening = false;
  let disposing = false;

  const notify = (message: string, kind: 'info' | 'error' | 'success' | 'warning' = 'info') =>
    state?.host.notify(message, kind);
  const grantKey = (pluginId: string, session: SessionRef) => pluginId + '|' + session.id + '|' + session.domain;
  const attachment = (pluginId: string, session: SessionRef, id: string) =>
    grants.get(grantKey(pluginId, session))?.get(id)?.record;

  function grant(
    pluginId: string, session: SessionRef, record: ChatAttachment, removed?: (id: string) => void, created = false,
  ) {
    const key = grantKey(pluginId, session);
    if (!grants.has(key)) grants.set(key, new Map());
    const before = grants.get(key)!.get(record.id);
    grants.get(key)!.set(record.id, {
      record, removed: removed ?? before?.removed, created: created || !!before?.created,
    });
  }

  // Context

  /** The current session, if the plugin may act in it with the files this frame was loaded from. */
  function usable(frame: Pick<Frame, 'pluginId' | 'base'>): SessionRef | null {
    const now = state?.host.session;
    return now && state!.active.get(frame.pluginId)?.assetBase[now.domain] === frame.base ? now : null;
  }

  function sessionOf(frame: Frame): SessionRef | null {
    const now = usable(frame);
    return now && (frame.bound === undefined || same(now, frame.bound)) ? copy(now) : null;
  }

  function context(frame: Frame): FrameContext {
    const { host, preferred, shortcuts } = state!;
    const session = sessionOf(frame);
    const { capabilities } = frame.manifest;
    return {
      session,
      agents: session && capabilities.includes('agents:send') ? sessionAgents(host.agents, session, preferred) : [],
      skills: session && capabilities.includes('skills:read') ? domainSkills(host.skills, session) : [],
      theme: pluginTheme(host.theme),
      networkAllowed: frame.domain !== 'WORK',
      forwardShortcuts: [...APP_SHORTCUTS, ...shortcuts],
    };
  }

  // Drags and the keyboard

  /** A frame swallows pointer movement, which 9hub's drags need. */
  function guard(frame: Frame) {
    if (frame.address.role === 'surface') frame.handle.element.style.pointerEvents = dragging ? 'none' : '';
  }
  const guardAll = () => frames.forEach(guard);
  // Only presses outside the frames reach this window, so these are drags of 9hub's own.
  const dragStart = () => { dragging = true; guardAll(); };
  const dragEnd = () => { if (dragging) { dragging = false; guardAll(); } };

  const focus = createFocusGuard({
    window: env.window,
    document: env.document,
    userActive: () => env.services.userActive(),
    frames: () => [...frames].map(frame => ({
      key: frame,
      element: frame.handle.element,
      pluginId: frame.pluginId,
      name: frame.manifest.name,
      hidden: frame.address.role === 'background',
      onFocus: frame.onFocus,
      onKeyboard: frame.onKeyboard,
    })),
    remove: (key, tellSurface) => {
      const frame = key as Frame;
      close(frame);
      if (tellSurface) frame.onStopped('keyboard');
    },
    notify,
  });
  // The window loses focus when a frame gets it; moving between two frames says nothing, hence the watch.
  const blurred = () => { dragEnd(); setTimeout(focus.check, 0); };

  function listen(on: boolean) {
    if (on === listening) return;
    listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    env.window[method]('pointerdown', dragStart, true);
    env.window[method]('pointerup', dragEnd, true);
    env.window[method]('pointercancel', dragEnd, true);
    env.window[method]('blur', blurred, true);
    focus.listen(on);
  }

  // Frames

  function close(frame: Frame) {
    frames.delete(frame);
    focus.forget(frame.handle.element);
    frame.handle.close();
    if (!frames.size) listen(false);
  }

  function cardsFor(plugin: { id: string; name: string }): CardOps {
    let ops = cards.get(plugin.id);
    if (!ops) cards.set(plugin.id, ops = createCardOps({
      pluginId: plugin.id,
      pluginName: plugin.name,
      attachment: (session, id) => attachment(plugin.id, session, id),
      onAction: (session, cardId, actionId) => cardAction(plugin.id, session, cardId, actionId),
      onDismiss: (session, cardId) => {
        if (!same(state?.host.session, session)) return;
        void background(plugin.id)?.handle.ready.then(
          endpoint => endpoint.emit('card.dismiss', { cardId }, session), () => {});
      },
    }));
    return ops;
  }

  function windowState(pluginId: string, session: SessionRef, window: WindowState) {
    if (disposing || !same(state?.host.session, session)) return;
    void background(pluginId)?.handle.ready.then(
      endpoint => endpoint.emit('window.state', window, session), () => {});
  }

  /** Asks the window's own frame, if it wants to be asked. A frame that fails to answer does not hold it open. */
  async function beforeClose(pluginId: string, session: SessionRef, id: string) {
    const frame = [...frames].find(({ address, closeGuard, bound, pluginId: owner }) => closeGuard
      && owner === pluginId && same(bound, session)
      && address.role === 'surface' && address.surface.type === 'window' && address.instance === id);
    if (!frame) return true;
    try {
      const endpoint = await frame.handle.ready;
      return (await endpoint.request('window.beforeClose', { id }, copy(session))).allow;
    } catch {
      return true;
    }
  }

  function onEvent(frame: Frame, event: GatedEvent) {
    if (event.event === 'resize') {
      // Never so small that a frame could hide while it has the keyboard.
      frame.onHeight?.(Math.max(MIN_FRAME_PX, Math.min(Math.ceil(event.data.height), LIMITS.cardHeightMax)));
      return;
    }
    // Input only counts from the frame the user is in, or a plugin could keep the screen unlocked.
    const { element } = frame.handle;
    if (frame.address.role !== 'surface') return;
    const focused = () => focus.has(element);
    if (event.event === 'activity') {
      const count = () => {
        if (!focused() || env.document.visibilityState === 'hidden' || !env.services.userActive()) return false;
        env.noteActivity();
        return true;
      };
      // A frame in its own process can report its first click before the page learns it has the focus.
      if (!count()) setTimeout(() => { if (frames.has(frame)) count(); }, 250);
    } else if (event.event === 'shortcut' && focused()) {
      if (LOCK_SHORTCUTS.some(shortcut => pressMatches(event.data, shortcut))) env.lockNow();
      // The gate built this press from a listed shortcut; the frame's own values are gone.
      else if (env.services.userActive()) env.pressShortcut(event.data, element);
    }
  }

  function deliver(sender: Frame, data: Payload, to: Parameters<typeof matches>[1], session: SessionRef | null) {
    if (session && sender.address.role !== 'background' && (!to || to.role === 'background'))
      background(sender.pluginId);
    const targets = [...frames].filter(frame => frame !== sender && frame.pluginId === sender.pluginId
      && same(sessionOf(frame), session) && matches(frame.address, to));
    for (const frame of targets) void frame.handle.ready.then(
      endpoint => endpoint.emit('message', { data, from: sender.address }, session), () => {});
    return targets.length;
  }

  function matches(address: FrameAddress, to: { role?: 'background'; surface?: string; instance?: string } | undefined) {
    if (!to) return true;
    if (to.role === 'background') return address.role === 'background';
    if (address.role !== 'surface') return !to.surface && !to.instance;
    return (!to.surface || address.surface.id === to.surface) && (!to.instance || address.instance === to.instance);
  }

  function open(
    plugin: InstalledPlugin, domain: DomainName, address: FrameAddress, container: HTMLElement,
    extra: Partial<Frame>, onStopped: (reason: StopReason) => void,
  ): Frame | null {
    const base = plugin.assetBase[domain];
    // No frame exists while the screen is locked, so none can read the PIN.
    if (locked || !base) return null;
    const { manifest } = plugin;
    let limiter = limiters.get(plugin.id);
    if (!limiter) limiters.set(plugin.id, limiter = createRateLimiter());
    const viewKey = () => [plugin.id, frame.bound?.id, address.role === 'surface' && address.surface.id,
      address.role === 'surface' && address.instance].join('|');
    const frame: Frame = {
      pluginId: plugin.id, manifest, domain, base, fingerprint: plugin.fingerprint,
      address, bound: undefined, handle: undefined as never, onStopped, running: 0, ...extra,
    };
    let budget = uploads.get(plugin.id);
    if (!budget) uploads.set(plugin.id, budget = createByteBudget(LIMITS.uploadBudgetBytes, LIMITS.uploadBudgetMs));
    const handlers = createHostHandlers({
      pluginId: plugin.id,
      pluginName: manifest.name,
      services: () => ({
        ...env.services, notify, attachToPrompt: state!.attachToPrompt, sendToAgent: state!.send,
      }),
      isOpen: () => !frame.handle.closed,
      agents: () => {
        const session = sessionOf(frame);
        return session ? sessionAgents(state!.host.agents, session, state!.preferred) : [];
      },
      skills: () => {
        const session = sessionOf(frame);
        return session ? domainSkills(state!.host.skills, session) : [];
      },
      attachment: (session, id) => attachment(plugin.id, session, id),
      created: (session, id) => !!grants.get(grantKey(plugin.id, session))?.get(id)?.created,
      grant: (session, record) => grant(plugin.id, session, record, undefined, true),
      reserveUpload: bytes => budget.take(bytes),
      // A surface acts for the user while they are in it; the background while it runs what they asked for.
      mayActForUser: () => frame.address.role === 'background'
        ? frame.running > 0 : focus.has(frame.handle.element),
      forget: (session, id) => {
        const entry = grants.get(grantKey(plugin.id, session));
        entry?.get(id)?.removed?.(id);
        entry?.delete(id);
      },
      setCloseGuard: enabled => { frame.closeGuard = enabled; },
      setViewState: value => {
        if (value === null) viewStates.delete(viewKey());
        else viewStates.set(viewKey(), value);
      },
      cards: cardsFor({ id: plugin.id, name: manifest.name }),
      windows: createWindowOps({
        pluginId: plugin.id,
        pluginName: manifest.name,
        onState: (session, window) => windowState(plugin.id, session, window),
        beforeClose: (session, id) => beforeClose(plugin.id, session, id),
      }),
      storageChanged: (domain, keys) => {
        for (const other of frames) {
          if (other === frame || other.pluginId !== plugin.id || sessionOf(other)?.domain !== domain) continue;
          void other.handle.ready.then(endpoint => endpoint.emit('storage.changed', { keys }), () => {});
        }
      },
      deliver: (data, to, session) => deliver(frame, data, to, session),
    });
    frame.handle = openFrame({
      window: env.window,
      container,
      src: base + manifest.entry,
      title: manifest.name,
      endpoint: () => ({
        manifest, frame: address, handlers, limiter,
        context: () => context(frame),
        data: frame.data,
        viewState: address.role === 'surface' ? viewStates.get(viewKey()) : undefined,
        onEvent: event => onEvent(frame, event),
      }),
      onStopped: reason => stopped(frame, reason),
    });
    focus.watch(frame.handle.element, manifest.name, address.role === 'surface' ? container : undefined);
    frames.add(frame);
    listen(true);
    guard(frame);
    // What `reconcile` compares with, so that the first change is sent too.
    frame.sent = JSON.stringify(context(frame));
    return frame;
  }

  function stopped(frame: Frame, reason: StopReason) {
    frames.delete(frame);
    focus.forget(frame.handle.element);
    frame.onStopped(reason);
    // The browser puts a plugin's frames in one process. A new frame would join a stuck one, so all go.
    if (reason === 'unresponsive') {
      for (const other of [...frames]) {
        if (other.pluginId !== frame.pluginId) continue;
        close(other);
        other.onStopped(reason);
      }
    }
    if (!frames.size) listen(false);
  }

  /** Marks the frame as acting for the user until it answers. */
  function userRequest<T>(frame: Frame, request: () => Promise<T>): Promise<T> {
    frame.running++;
    return request().finally(() => { frame.running--; });
  }

  /** The plugin's background frame for the current domain, started if need be. */
  function background(pluginId: string): Frame | null {
    const now = state?.host.session;
    const plugin = now && state!.active.get(pluginId);
    if (!plugin) return null;
    for (const frame of frames) {
      if (frame.pluginId !== pluginId || frame.address.role !== 'background') continue;
      if (frame.base === plugin.assetBase[now.domain] && frame.fingerprint === plugin.fingerprint) return frame;
      close(frame);
    }
    if (locked) return null;
    if (!hidden?.isConnected) {
      hidden = env.document.createElement('div');
      hidden.setAttribute('aria-hidden', 'true');
      hidden.setAttribute('data-plugin-background', '');
      hidden.inert = true;
      hidden.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;overflow:hidden';
      env.document.body.appendChild(hidden);
    }
    return open(plugin, now!.domain, { role: 'background' }, hidden, {}, reason => {
      // A failed start already fails the request that asked for it. The next one starts a new frame.
      if (reason !== 'timeout') notify(plugin.manifest.name + ' stopped. It restarts on its next use.', 'error');
    });
  }

  async function cardAction(pluginId: string, session: SessionRef, cardId: string, actionId: string) {
    if (!same(state?.host.session, session)) return;
    const frame = background(pluginId);
    if (!frame) return;
    try {
      await userRequest(frame, async () =>
        (await frame.handle.ready).request('card.action', { cardId, actionId }, session));
    } catch (error) {
      notify(frame.manifest.name + ': ' + (error instanceof Error ? error.message : 'Failed'), 'error');
    }
  }

  /** Changes when a surface must be loaded again; undefined while it may not run. */
  function surfaceSource(pluginId: string, session?: SessionRef): string | undefined {
    const now = state?.host.session;
    const of = session ?? now;
    if (locked || !of) return;
    const plugin = session
      ? state!.installed.find(candidate => candidate.id === pluginId && candidate.enabled)
      : state!.active.get(pluginId);
    const base = plugin?.assetBase[of.domain];
    // With the files of another domain current, `reconcile` closes the frame.
    if (!base || (session && now && state!.active.get(pluginId)?.assetBase[now.domain] !== base)) return;
    return [base, plugin!.fingerprint, of.id, of.domain].join('|');
  }

  return {
    /** Cheap, and safe to call while rendering: it only replaces what messages are checked against. */
    update(next: ManagerState) { state = next; },

    /** Closes frames that may no longer run, drops their cards, and sends changed context. */
    reconcile() {
      if (!state?.loaded) return;
      const { installed, active, host } = state;
      const byId = new Map(installed.map(plugin => [plugin.id, plugin]));
      const now = host.session;
      for (const frame of [...frames]) {
        const plugin = byId.get(frame.pluginId);
        const current = plugin?.enabled && plugin.fingerprint === frame.fingerprint
          && Object.values(plugin.assetBase).includes(frame.base)
          // With no session (another view), a frame waits; in one, it must match that domain.
          && (!now || active.get(plugin.id)?.assetBase[now.domain] === frame.base);
        if (!current) { close(frame); continue; }
        const sent = JSON.stringify(context(frame));
        if (frame.sent !== sent) frame.handle.endpoint()?.updateContext();
        frame.sent = sent;
      }
      for (const record of getPluginCards()) {
        if (record.installed && !byId.get(record.pluginId)?.assetBase[record.domain])
          removePluginCard(record, record.card.id);
      }
      for (const record of getPluginWindows()) {
        if (record.installed && !byId.get(record.pluginId)?.assetBase[record.domain])
          closePluginWindow(record, record.windowId);
      }
      for (const id of cards.keys()) if (!byId.has(id)) cards.delete(id);
      for (const key of grants.keys()) if (!byId.has(key.split('|')[0])) grants.delete(key);
    },

    /** False if the command cannot start: no session, or the plugin is not active in it. */
    runCommand(pluginId: string, commandId: string, invocation: CommandInvocation): Promise<void> | false {
      const frame = background(pluginId);
      if (!frame) return false;
      const session = copy(state!.host.session!);
      return userRequest(frame, () => frame.handle.ready
        .then(endpoint => endpoint.request('command.run', { commandId, invocation }, session))
        .then(() => {}));
    },

    /**
     * Gives a picture to the plugin's background frame, with a grant for the attachment behind it.
     * False if it cannot start. `removed` runs if the plugin deletes that attachment.
     */
    runImageAction(
      pluginId: string, actionId: string,
      image: { file: Blob; name: string; record: ChatAttachment },
      target?: string, removed?: (id: string) => void,
    ): Promise<void> | false {
      const frame = background(pluginId);
      if (!frame) return false;
      const session = copy(state!.host.session!);
      grant(pluginId, session, image.record, removed);
      const { type } = image.file;
      return userRequest(frame, () => frame.handle.ready
        .then(endpoint => endpoint.request('image.run', {
          actionId,
          image: {
            name: image.name, mimeType: type, data: image.file.slice(0, image.file.size, type),
            attachmentId: image.record.id, targetHerdrId: target,
          },
        }, session))
        .then(() => {}));
    },

    mountSurface(spec: SurfaceSpec): SurfaceHandle | null {
      const session = spec.session ?? state?.host.session;
      if (!session || !surfaceSource(spec.pluginId, spec.session)) return null;
      const plugin = state!.installed.find(candidate => candidate.id === spec.pluginId);
      const declared = plugin?.manifest.surfaces?.some(s => s.id === spec.surfaceId && s.type === spec.type);
      if (!plugin || !declared) return null;
      const address: FrameAddress = {
        role: 'surface', surface: { id: spec.surfaceId, type: spec.type }, instance: spec.instance,
      };
      const frame = open(plugin, session.domain, address, spec.container,
        {
          bound: copy(session), data: spec.data,
          onHeight: spec.onHeight, onFocus: spec.onFocus, onKeyboard: spec.onKeyboard,
        },
        reason => spec.onStopped?.(reason));
      if (!frame) return null;
      const emit = (send: (endpoint: Awaited<PluginFrame['ready']>) => void) =>
        void frame.handle.ready.then(send, () => {});
      return {
        setData(data) {
          if (data === frame.data) return;
          frame.data = data;
          // Not connected yet: `init` will carry it.
          if (frame.handle.endpoint()) emit(endpoint => endpoint.emit('surface.data', { data }, frame.bound));
        },
        setVisible(visible) { emit(endpoint => endpoint.emit('visibility', { visible }, frame.bound)); },
        close: () => close(frame),
      };
    },

    surfaceSource,

    /** Lets a plugin use an attachment in one session, e.g. one the user handed to it. */
    grantAttachment: grant,

    /** Locking removes every frame; surfaces load again afterwards, the background on its next use. */
    setLocked(next: boolean) {
      locked = next;
      if (locked) for (const frame of [...frames]) close(frame);
    },

    /** Closes every frame. The manager can be used again afterwards. */
    dispose() {
      for (const frame of [...frames]) close(frame);
      for (const record of getPluginCards()) if (record.installed) removePluginCard(record, record.card.id);
      // Closing a window reports it, which must not start a frame again.
      disposing = true;
      for (const record of getPluginWindows()) if (record.installed) closePluginWindow(record, record.windowId);
      disposing = false;
      hidden?.remove();
      listen(false);
      focus.dispose();
    },
  };
}

export type FrameManager = ReturnType<typeof createFrameManager>;
