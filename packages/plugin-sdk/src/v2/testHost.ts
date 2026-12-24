// An in-memory 9hub for plugin tests. It uses the real channel, gate and client, so a request that
// 9hub would refuse is refused here too.

import type { CommandSource } from '../commands.js';
import type { AgentTarget, DomainName, SkillRecord, ThemeInfo } from '../shared.js';
import { utf8Bytes } from './check.js';
import { connectPlugin, type PluginClient, type PluginOptions } from './client.js';
import { createRateLimiter, matchManifestCommand, type GatedEvent, type RateLimiter } from './gate.js';
import { assertStorageQuota, createByteBudget, createHostEndpoint, type HostEndpoint, type HostHandlers } from './host.js';
import { LIMITS } from './limits.js';
import { parseManifestV2 } from './manifest.js';
import { HubError, type ProtocolError } from './protocol.js';
import { APP_SHORTCUTS } from './shortcuts.js';
import type {
  AgentSendInput, AttachmentInfo, CardInput, CommandInvocation, FrameAddress, FrameContext, Json,
  MessageTarget, NotifyKind, PluginManifestV2, PromptInput, SessionRef, WindowInput,
} from './types.js';

export interface TestHostOptions {
  /** The contents of manifest.json. */
  manifest: unknown;
  session?: SessionRef | null;
  domain?: DomainName;
  agents?: AgentTarget[];
  skills?: SkillRecord[];
  theme?: ThemeInfo;
  storage?: Map<string, unknown>;
  /** The user's answer to agent messages and links. Default: yes. */
  confirm?: (method: 'agents.send' | 'link.open', params: unknown) => boolean | Promise<boolean>;
  /** Rate limits are off unless a limiter is given, so that tests need not pace themselves. */
  limiter?: RateLimiter;
}

export interface TestWindow {
  window: WindowInput;
  minimized: boolean;
  focused: boolean;
  closeGuard: boolean;
}

interface Frame {
  address: FrameAddress;
  session: SessionRef | null;
  endpoint: HostEndpoint;
  client: PluginClient;
}

const unlimited: RateLimiter = { allow: () => true };
const theme: ThemeInfo = {
  fontSize: 14,
  viewScale: 1,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  tokens: {
    bgMain: '#282c34', bgChrome: '#21252b', bgElevated: '#2c313a', bgPty: '#1e222a',
    border: '#3b4048', borderSubtle: '#2f343d',
    textPrimary: '#abb2bf', textSecondary: '#868d9a', textMuted: '#636b78',
    blue: '#61afef', cyan: '#56b6c2', green: '#98c379', purple: '#c678dd',
    yellow: '#e5c07b', red: '#e06c75', isLight: false,
  },
};

export type TestHost = ReturnType<typeof createTestHost>;

export function createTestHost(options: TestHostOptions) {
  const parsed = parseManifestV2(options.manifest);
  if (!parsed.ok) throw new Error('Invalid manifest: ' + parsed.errors.join('; '));
  const manifest: PluginManifestV2 = parsed.manifest;
  let session: SessionRef | null = options.session === undefined
    ? { id: 'fake', domain: options.domain ?? manifest.domains[0] }
    : options.session;
  const limiter = options.limiter ?? unlimited;
  const frames = new Set<Frame>();
  const storage = options.storage ?? new Map<string, unknown>();
  const viewStates = new Map<string, Json>();
  const cards = new Map<string, CardInput>();
  const cardSessions = new Map<string, string>();
  const windows = new Map<string, TestWindow>();
  const windowSessions = new Map<string, string>();
  const attachments = new Map<string, { info: AttachmentInfo; data: Blob }>();
  const notifications: { message: string; kind?: NotifyKind }[] = [];
  const deletes: string[] = [];
  const sends: (AgentSendInput & { herdrId: string })[] = [];
  const prompts: PromptInput[] = [];
  const savedFiles: { name: string; data: Blob }[] = [];
  const openedLinks: string[] = [];
  const events: GatedEvent[] = [];
  const refused: ProtocolError[] = [];
  let uploads = 0;
  const budget = createByteBudget(LIMITS.uploadBudgetBytes, LIMITS.uploadBudgetMs);

  const has = (capability: string) => (manifest.capabilities as string[]).includes(capability);
  function context(): FrameContext {
    return structuredClone({
      session,
      agents: has('agents:send') && session ? options.agents ?? [] : [],
      skills: has('skills:read') && session ? options.skills ?? [] : [],
      theme: options.theme ?? theme,
      networkAllowed: session?.domain !== 'WORK',
      forwardShortcuts: [...APP_SHORTCUTS, ...(manifest.commands ?? []).flatMap(c => c.shortcut ? [c.shortcut] : [])],
    });
  }

  const background = () => [...frames].find(frame => frame.address.role === 'background');
  const instanceFrames = (type: 'card' | 'window', instance: string) => [...frames].filter(frame =>
    frame.address.role === 'surface' && frame.address.surface.type === type && frame.address.instance === instance);
  function drop(frame: Frame) {
    frames.delete(frame);
    frame.client.close();
    frame.endpoint.close();
  }
  /** A frame may remove its own card or window: let the reply reach it before it goes. */
  function dropLater(frame: Frame) {
    frames.delete(frame);
    setTimeout(() => drop(frame), 5);
  }

  function owned(ids: readonly string[] | undefined) {
    for (const id of ids ?? []) if (!attachments.has(id)) throw new HubError('not_found', 'Unknown attachment');
  }
  function checkImages(card: Partial<CardInput>) {
    owned((card.images ?? []).flatMap(image =>
      typeof image.source === 'object' && 'attachmentId' in image.source ? [image.source.attachmentId] : []));
  }
  function ownCard(id: string) {
    return cardSessions.get(id) === session?.id ? cards.get(id) : undefined;
  }
  function removeCard(id: string) {
    cards.delete(id);
    cardSessions.delete(id);
    instanceFrames('card', id).forEach(dropLater);
  }
  function windowState(id: string, open: boolean) {
    const record = windows.get(id);
    background()?.endpoint.emit('window.state', {
      id, open, minimized: open && !!record?.minimized, focused: open && !!record?.focused,
    }, session);
    for (const frame of instanceFrames('window', id))
      frame.endpoint.emit('visibility', { visible: open && !record?.minimized }, frame.session);
  }
  function requireWindow(id: string) {
    const record = windowSessions.get(id) === session?.id ? windows.get(id) : undefined;
    if (!record) throw new HubError('not_found', 'Unknown window');
    return record;
  }
  function closeWindow(id: string) {
    if (!windows.has(id) || windowSessions.get(id) !== session?.id) return;
    windows.delete(id);
    windowSessions.delete(id);
    windowState(id, false);
    instanceFrames('window', id).forEach(dropLater);
  }
  const storageKey = (domain: DomainName, key: string) => `niu:plugin:${manifest.id}:${domain}:${key}`;
  function domainStorage(domain: DomainName) {
    const prefix = storageKey(domain, '');
    return new Map([...storage].flatMap(([key, value]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), value] as const] : []));
  }
  function storageChanged(source: FrameAddress, key: string) {
    for (const frame of frames) {
      if (frame.address !== source) frame.endpoint.emit('storage.changed', { keys: [key] }, session);
    }
  }
  const viewStateKey = (frame: FrameAddress, scope: SessionRef) =>
    frame.role === 'surface' ? JSON.stringify([scope.id, scope.domain, frame.surface.id, frame.instance]) : '';
  const targets = (frame: Frame, to: MessageTarget) =>
    (to.role === undefined || frame.address.role === to.role)
    && (to.surface === undefined || frame.address.role === 'surface' && frame.address.surface.id === to.surface)
    && (to.instance === undefined || frame.address.role === 'surface' && frame.address.instance === to.instance);
  const ask = async (method: 'agents.send' | 'link.open', params: unknown) =>
    options.confirm ? options.confirm(method, params) : true;

  const handlers: HostHandlers = {
    'notify': (params) => { notifications.push(params); return {}; },
    'storage.get': ({ key }, { session: scope }) =>
      ({ value: structuredClone(storage.get(storageKey(scope!.domain, key))) as Json | undefined }),
    'storage.set': ({ key, value }, { session: scope, frame }) => {
      assertStorageQuota(domainStorage(scope!.domain), key, value);
      storage.set(storageKey(scope!.domain, key), structuredClone(value));
      storageChanged(frame, key);
      return {};
    },
    'storage.delete': ({ key }, { session: scope, frame }) => {
      if (storage.delete(storageKey(scope!.domain, key))) storageChanged(frame, key);
      return {};
    },
    'storage.keys': (_, { session: scope }) => ({ keys: [...domainStorage(scope!.domain).keys()] }),
    'viewState.set': ({ state }, { session: scope, frame }) => {
      if (state === null) viewStates.delete(viewStateKey(frame, scope!));
      else viewStates.set(viewStateKey(frame, scope!), state);
      return {};
    },
    'card.publish': ({ card }, { session: scope }) => {
      checkImages(card);
      cards.set(card.id, card);
      cardSessions.set(card.id, scope!.id);
      const own = [...cards.keys()].filter(id => cardSessions.get(id) === scope!.id);
      own.slice(0, Math.max(0, own.length - LIMITS.cardsPerSession)).forEach(removeCard);
      return {};
    },
    'card.update': ({ id, patch }) => {
      const card = ownCard(id);
      if (!card) return {};
      checkImages(patch);
      cards.set(id, { ...card, ...patch, id });
      if ('surface' in patch) {
        for (const frame of instanceFrames('card', id))
          frame.endpoint.emit('surface.data', { data: patch.surface?.data }, frame.session);
      }
      return {};
    },
    'card.remove': ({ id }) => { if (ownCard(id)) removeCard(id); return {}; },
    'card.clear': () => { [...cards.keys()].filter(ownCard).forEach(removeCard); return {}; },
    'window.open': ({ window }) => {
      const existing = windows.get(window.id);
      if (!existing && windows.size >= LIMITS.windowsPerSession) throw new HubError('unavailable', 'Too many windows');
      const minimized = !!window.minimized;
      for (const record of windows.values()) if (!minimized) record.focused = false;
      windows.set(window.id, { window, minimized, focused: !minimized, closeGuard: existing?.closeGuard ?? false });
      windowSessions.set(window.id, session!.id);
      for (const frame of instanceFrames('window', window.id))
        frame.endpoint.emit('surface.data', { data: window.data }, frame.session);
      windowState(window.id, true);
      return {};
    },
    'window.update': ({ id, patch }) => {
      const record = requireWindow(id);
      record.window = { ...record.window, ...patch, id };
      if ('data' in patch) {
        for (const frame of instanceFrames('window', id))
          frame.endpoint.emit('surface.data', { data: patch.data }, frame.session);
      }
      return {};
    },
    'window.focus': ({ id }) => {
      const record = requireWindow(id);
      for (const other of windows.values()) other.focused = false;
      Object.assign(record, { minimized: false, focused: true });
      windowState(id, true);
      return {};
    },
    'window.minimize': ({ id }) => {
      Object.assign(requireWindow(id), { minimized: true, focused: false });
      windowState(id, true);
      return {};
    },
    'window.close': ({ id }) => { closeWindow(id); return {}; },
    'window.setCloseGuard': ({ enabled }, { frame }) => {
      if (frame.role === 'surface') requireWindow(frame.instance).closeGuard = enabled;
      return {};
    },
    'attachments.upload': ({ name, mimeType, data }) => {
      budget.take(data.size);
      const id = 'att-' + ++uploads;
      const attachment = { id, name, mimeType, size: data.size, isImage: mimeType.startsWith('image/') };
      attachments.set(id, { info: attachment, data });
      return { attachment };
    },
    'attachments.delete': ({ id }) => {
      owned([id]);
      attachments.delete(id);
      deletes.push(id);
      return {};
    },
    'prompt.attach': (params) => { owned(params.attachmentIds); prompts.push(params); return {}; },
    'agents.send': async (params, call) => {
      owned(params.attachmentIds);
      const target = options.agents?.find(agent => agent.herdrId === params.herdrId);
      if (!target) throw new HubError('not_found', 'Unknown agent in this session');
      if (target.blocked) throw new HubError('unavailable', 'Agent is waiting for your answer');
      if (params.skillSlug && !options.skills?.some(skill => skill.slug === params.skillSlug))
        throw new HubError('not_found', 'Skill unavailable');
      const sent = await ask('agents.send', params);
      call.assertSession();
      if (sent) sends.push(params);
      return { sent };
    },
    'file.save': (params) => { savedFiles.push(params); return { saved: true }; },
    'link.open': async ({ url }) => {
      const opened = await ask('link.open', { url });
      if (opened) openedLinks.push(url);
      return { opened };
    },
    'message.send': ({ data, to }, { frame, session: scope }) => {
      const receivers = [...frames].filter(other => other.address !== frame
        && other.session?.id === scope?.id && targets(other, to ?? {}));
      // The background frame outlives sessions.
      const bg = background();
      if (bg && bg.address !== frame && targets(bg, to ?? {}) && !receivers.includes(bg)) receivers.push(bg);
      for (const other of receivers) other.endpoint.emit('message', { data, from: frame }, scope);
      return { delivered: receivers.length };
    },
  };

  async function open(address: FrameAddress, plugin: PluginOptions, data?: CardInput['surface'] | WindowInput) {
    const channel = new MessageChannel();
    const endpoint = createHostEndpoint({
      port: channel.port1,
      manifest,
      frame: address,
      context,
      handlers,
      limiter,
      data: data?.data,
      viewState: session ? viewStates.get(viewStateKey(address, session)) : undefined,
      onEvent: event => { events.push(event); },
      onRefused: error => { refused.push(error); },
    });
    const frame = { address, session: address.role === 'background' ? null : session, endpoint } as Frame;
    try {
      frame.client = await connectPlugin({ ...plugin, port: channel.port2, applyTheme: false });
      await endpoint.started;
    } catch (error) {
      endpoint.close();
      throw error;
    }
    frames.add(frame);
    return frame.client;
  }

  function requireBackground() {
    const frame = background();
    if (!frame) throw new Error('Call start() first');
    return frame;
  }

  /** Lets events cross the channel. */
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 10));

  async function runCommand(commandId: string, invocation: CommandInvocation = { source: 'palette', rawArgs: '', args: [] }) {
    if (!manifest.commands?.some(c => c.id === commandId)) throw new Error('Unknown command: ' + commandId);
    await requireBackground().endpoint.request('command.run', { commandId, invocation }, session);
  }

  return {
    manifest,
    get context() { return context(); },
    cards, windows, attachments, storage, notifications, deletes, sends, prompts, savedFiles, openedLinks,
    /** Activity, shortcut, resize and lifecycle events the frames sent. */
    events,
    /** Every request the host refused, with its reason. */
    refused,
    settle,

    /** Starts the background frame. */
    start: (plugin: PluginOptions) => open({ role: 'background' }, plugin),

    /** Opens a surface frame. `instance` is a card or window id. */
    openSurface(surfaceId: string, plugin: PluginOptions = {}, instance = surfaceId) {
      const surface = manifest.surfaces?.find(s => s.id === surfaceId);
      if (!surface) throw new Error('Unknown surface: ' + surfaceId);
      const data = surface.type === 'card' ? cards.get(instance)?.surface
        : surface.type === 'window' ? windows.get(instance)?.window : undefined;
      return open({ role: 'surface', surface: { id: surface.id, type: surface.type }, instance }, plugin, data);
    },

    runCommand,

    /** Matches text as the prompt bar does. Resolves to false if it is not this plugin's command. */
    async runCommandText(input: string, source: CommandSource = 'prompt') {
      const hit = matchManifestCommand(manifest, input);
      if (!hit) return false;
      const { command, label, rawArgs, args } = hit;
      await runCommand(command.id, { source, label, rawArgs, args });
      return true;
    },

    async runImageAction(actionId: string, data: Blob, name = 'image.png') {
      if (!manifest.imageActions?.some(a => a.id === actionId)) throw new Error('Unknown image action: ' + actionId);
      // Like 9hub, give the plugin a temporary attachment it may use and delete.
      const attachment = handlers['attachments.upload']({ name, mimeType: data.type, data }, null as never);
      const { id } = (attachment as { attachment: AttachmentInfo }).attachment;
      await requireBackground().endpoint.request(
        'image.run', { actionId, image: { name, mimeType: data.type, data, attachmentId: id } }, session);
    },

    async clickCardAction(cardId: string, actionId: string) {
      const action = ownCard(cardId)?.actions?.find(a => a.id === actionId);
      if (!action || action.disabled) throw new Error('No such enabled card action');
      await requireBackground().endpoint.request('card.action', { cardId, actionId }, session);
    },

    async dismissCard(cardId: string) {
      if (!ownCard(cardId)) return;
      removeCard(cardId);
      requireBackground().endpoint.emit('card.dismiss', { cardId }, session);
      await settle();
    },

    /** The user clicks the window's close button. Resolves to true if it closed. */
    async requestWindowClose(windowId: string) {
      if (requireWindow(windowId).closeGuard) {
        const [frame] = instanceFrames('window', windowId);
        if (frame) {
          const { allow } = await frame.endpoint.request('window.beforeClose', { id: windowId }, frame.session)
            .catch(() => ({ allow: true }));
          if (!allow) return false;
        }
      }
      closeWindow(windowId);
      await settle();
      return true;
    },

    /** Surface frames belong to their session and are closed; the background frame stays. */
    async switchSession(next: SessionRef | null) {
      session = next && { ...next };
      [...frames].filter(frame => frame.address.role === 'surface').forEach(drop);
      for (const frame of frames) frame.endpoint.updateContext();
      await settle();
    },

    /** Total stored bytes for the current domain. */
    storageBytes: () => session
      ? [...domainStorage(session.domain)].reduce((sum, [k, v]) => sum + utf8Bytes(k) + utf8Bytes(JSON.stringify(v)), 0)
      : 0,

    close() { [...frames].forEach(drop); },
  };
}

export { createRateLimiter };
