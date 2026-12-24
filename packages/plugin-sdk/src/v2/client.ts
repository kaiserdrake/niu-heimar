// The plugin's side of protocol v2. Bundled into the plugin; runs in its sandboxed frames.

import type { PortLike } from './host.js';
import { TIMEOUTS } from './limits.js';
import {
  HubError, isConnectMessage, readyMessage, type FrameEventName, type FrameEvents,
  type FrameMethod, type FrameMethods, type HostEventName, type HostEvents, type InitMessage,
} from './protocol.js';
import { LOCK_SHORTCUTS, pressMatches } from './shortcuts.js';
import type {
  AgentSendInput, AttachmentInfo, CardInput, CardPatch, CommandInvocation, FrameAddress, FrameContext,
  ImageInput, Json, MessageTarget, NotifyKind, Payload, PromptInput, SessionRef, ShortcutPress,
  WindowInput, WindowPatch,
} from './types.js';
import type { ThemeInfo } from '../shared.js';

export type { PortLike };
export { HubError } from './protocol.js';
export type * from './types.js';

/** Everything a plugin can ask of 9hub, bound to one session. */
export interface Hub {
  readonly session: SessionRef | null;
  notify(message: string, kind?: NotifyKind): Promise<void>;
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  cards: {
    publish(card: CardInput): Promise<void>;
    update(id: string, patch: CardPatch): Promise<void>;
    remove(id: string): Promise<void>;
    clear(): Promise<void>;
  };
  windows: {
    open(window: WindowInput): Promise<void>;
    update(id: string, patch: WindowPatch): Promise<void>;
    focus(id: string): Promise<void>;
    minimize(id: string): Promise<void>;
    close(id: string): Promise<void>;
  };
  attachments: {
    upload(data: Blob, name: string): Promise<AttachmentInfo>;
    delete(id: string): Promise<void>;
  };
  prompt: { attach(input: PromptInput): Promise<void> };
  /** Resolves to false if the user declines. */
  agents: { send(herdrId: string, input: AgentSendInput): Promise<boolean> };
  files: { save(name: string, data: Blob): Promise<boolean> };
  links: { open(url: string): Promise<boolean> };
  messages: { send(data: Payload, to?: MessageTarget): Promise<number> };
}

export interface PluginClient extends Hub {
  readonly pluginId: string;
  readonly frame: FrameAddress;
  readonly context: FrameContext;
  /** Data of this card or window surface. */
  readonly data: Payload | undefined;
  /** What this surface saved before it was last reloaded. */
  readonly viewState: Json | undefined;
  /** The same operations bound to another session, e.g. one kept from an earlier handler. */
  for(session: SessionRef | null): Hub;
  on<E extends HostEventName>(event: E, listener: (data: HostEvents[E], hub: Hub) => void): () => void;
  setViewState(state: Json): Promise<void>;
  setCloseGuard(enabled: boolean): Promise<void>;
  /** Cards report their height automatically in a browser. */
  resize(height: number): void;
  reportActivity(): void;
  close(): void;
}

export interface PluginOptions {
  /** Background frame: keyed by command id. */
  commands?: Record<string, (invocation: CommandInvocation, hub: Hub, client: PluginClient) => void | Promise<void>>;
  /** Background frame: keyed by image action id. */
  imageActions?: Record<string, (image: ImageInput, hub: Hub, client: PluginClient) => void | Promise<void>>;
  /** Background frame: keyed by card action id. */
  cardActions?: Record<string, (event: { cardId: string }, hub: Hub, client: PluginClient) => void | Promise<void>>;
  /** Window frame with a close guard: return false to keep the window open. Answer quickly. */
  beforeClose?: (client: PluginClient) => boolean | Promise<boolean>;
  /** Register event listeners here; 9hub sends nothing until it returns. */
  setup?: (client: PluginClient) => void | Promise<void>;
  /** For tests. In a frame the port comes from 9hub. */
  port?: PortLike;
  /** Copy 9hub's theme into CSS variables. Default true. */
  applyTheme?: boolean;
}

/** Waits for 9hub's `connect` message, accepting it only from the parent window. */
function portFromParent(): Promise<PortLike> {
  return new Promise(resolve => {
    function receive(event: MessageEvent) {
      if (event.source !== window.parent || !isConnectMessage(event.data) || !event.ports[0]) return;
      window.removeEventListener('message', receive);
      resolve(event.ports[0]);
    }
    window.addEventListener('message', receive);
    window.parent.postMessage(readyMessage, '*');
  });
}

export async function connectPlugin(options: PluginOptions = {}): Promise<PluginClient> {
  const port = options.port ?? await portFromParent();
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  const listeners = new Map<HostEventName, Set<(data: any, hub: Hub) => void>>();
  // Messages that arrive before the first listener, e.g. before a UI framework has mounted.
  const unread: [data: any, session: SessionRef | null][] = [];
  const cleanups: (() => void)[] = [];
  let nextId = 0;
  let closed = false;
  let lastActivity = -Infinity;
  let height = -1;
  let sentHeight = -1;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;

  let receiveInit!: (init: InitMessage) => void;
  const initialised = new Promise<InitMessage>(resolve => { receiveInit = resolve; });
  let client: PluginClient;
  let context: FrameContext;
  let data: Payload | undefined;
  let viewState: Json | undefined;

  function post(message: Record<string, unknown>) {
    if (!closed) port.postMessage(message);
  }
  function emit<E extends FrameEventName>(event: E, value: FrameEvents[E]) {
    post({ v: 2, kind: 'event', event, data: value });
  }
  function call<M extends FrameMethod>(
    method: M, params: FrameMethods[M]['params'], session: SessionRef | null,
  ): Promise<FrameMethods[M]['result']> {
    if (closed) return Promise.reject(new HubError('unavailable', 'The connection to 9hub is closed'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        post({ v: 2, kind: 'request', id, method, params, session });
      } catch (error) {
        pending.delete(id);
        reject(new HubError('bad_request', 'Cannot send this value: ' + String(error)));
      }
    });
  }

  function hubFor(session: () => SessionRef | null): Hub {
    const done = () => {};
    const request = <M extends FrameMethod>(method: M, params: FrameMethods[M]['params']) =>
      call(method, params, session());
    return {
      get session() { return session(); },
      notify: (message, kind) => request('notify', { message, kind }).then(done),
      storage: {
        get: <T>(key: string) => request('storage.get', { key }).then(r => r.value as T | undefined),
        set: (key, value) => request('storage.set', { key, value: value as Json }).then(done),
        delete: key => request('storage.delete', { key }).then(done),
        keys: () => request('storage.keys', {}).then(r => r.keys),
      },
      cards: {
        publish: card => request('card.publish', { card }).then(done),
        update: (id, patch) => request('card.update', { id, patch }).then(done),
        remove: id => request('card.remove', { id }).then(done),
        clear: () => request('card.clear', {}).then(done),
      },
      windows: {
        open: window => request('window.open', { window }).then(done),
        update: (id, patch) => request('window.update', { id, patch }).then(done),
        focus: id => request('window.focus', { id }).then(done),
        minimize: id => request('window.minimize', { id }).then(done),
        close: id => request('window.close', { id }).then(done),
      },
      attachments: {
        upload: (blob, name) =>
          request('attachments.upload', { name, mimeType: blob.type, data: blob }).then(r => r.attachment),
        delete: id => request('attachments.delete', { id }).then(done),
      },
      prompt: { attach: input => request('prompt.attach', input).then(done) },
      agents: { send: (herdrId, input) => request('agents.send', { ...input, herdrId }).then(r => r.sent) },
      files: { save: (name, blob) => request('file.save', { name, data: blob }).then(r => r.saved) },
      links: { open: url => request('link.open', { url }).then(r => r.opened) },
      messages: { send: (value, to) => request('message.send', { data: value, to }).then(r => r.delivered) },
    };
  }

  const scoped = (session: SessionRef | null) => hubFor(() => session);

  async function answer(id: number, method: string, params: any, session: SessionRef | null) {
    try {
      const hub = scoped(session);
      let result: unknown = {};
      const missing = (what: string) => new HubError('not_found', 'The plugin does not handle ' + what);
      const own = <T>(map: Record<string, T> | undefined, key: string, what: string): T => {
        if (!map || !Object.hasOwn(map, key)) throw missing(what + ' ' + key);
        return map[key];
      };
      if (method === 'command.run')
        await own(options.commands, params.commandId, 'command')(params.invocation, hub, client);
      else if (method === 'image.run')
        await own(options.imageActions, params.actionId, 'image action')(params.image, hub, client);
      else if (method === 'card.action')
        await own(options.cardActions, params.actionId, 'card action')({ cardId: params.cardId }, hub, client);
      else if (method === 'window.beforeClose')
        result = { allow: options.beforeClose ? await options.beforeClose(client) !== false : true };
      else throw missing(method);
      post({ v: 2, kind: 'response', id, ok: true, result });
    } catch (error) {
      post({
        v: 2, kind: 'response', id, ok: false,
        error: { code: 'failed', message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  function dispatch(event: HostEventName, value: any, session: SessionRef | null) {
    if (event === 'ping') return emit('pong', {});
    if (event === 'context') {
      context = value.context;
      if (options.applyTheme !== false) applyTheme(context.theme);
    }
    if (event === 'surface.data') data = value.data;
    const set = listeners.get(event);
    if (!set?.size) {
      if (event === 'message' && unread.length < 50) unread.push([value, session]);
      return;
    }
    for (const listener of [...set]) {
      // One faulty listener must not stop the others.
      try { listener(value, scoped(session)); } catch (error) { console.error(error); }
    }
  }

  port.onmessage = ({ data: message }) => {
    if (closed || message?.v !== 2) return;
    if (message.kind === 'init') receiveInit(message);
    else if (message.kind === 'response') {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.ok) waiter.resolve(message.result);
      else waiter.reject(new HubError(message.error.code, message.error.message));
    } else if (message.kind === 'request') void answer(message.id, message.method, message.params, message.session ?? null);
    else if (message.kind === 'event') dispatch(message.event, message.data, message.session ?? context?.session ?? null);
  };
  port.start?.();

  const init = await initialised;
  context = init.context;
  data = init.data;
  viewState = init.viewState;

  client = Object.defineProperties(hubFor(() => context.session) as PluginClient, {
    session: { get: () => context.session, enumerable: true },
    pluginId: { value: init.pluginId, enumerable: true },
    frame: { value: init.frame, enumerable: true },
    context: { get: () => context, enumerable: true },
    data: { get: () => data, enumerable: true },
    viewState: { get: () => viewState, enumerable: true },
  });
  Object.assign(client, {
    for: scoped,
    on(event: HostEventName, listener: (value: any, hub: Hub) => void) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, set = new Set());
      set.add(listener);
      if (event === 'message') for (const [value, session] of unread.splice(0)) listener(value, scoped(session));
      return () => void set.delete(listener);
    },
    async setViewState(state: Json) {
      await call('viewState.set', { state }, context.session);
      viewState = state;
    },
    setCloseGuard: (enabled: boolean) => call('window.setCloseGuard', { enabled }, context.session).then(() => {}),
    resize(next: number) {
      height = Math.max(0, Math.ceil(next));
      if (resizeTimer !== undefined) return;
      const flush = () => {
        if (height === sentHeight) { resizeTimer = undefined; return; }
        sentHeight = height;
        emit('resize', { height });
        resizeTimer = setTimeout(flush, TIMEOUTS.resizeIntervalMs);
      };
      flush();
    },
    reportActivity() {
      const now = Date.now();
      if (now - lastActivity < TIMEOUTS.activityIntervalMs) return;
      lastActivity = now;
      emit('activity', {});
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(resizeTimer);
      cleanups.splice(0).forEach(cleanup => cleanup());
      for (const waiter of pending.values()) waiter.reject(new HubError('unavailable', 'The connection to 9hub is closed'));
      pending.clear();
      port.onmessage = null;
      port.close();
    },
  } satisfies Partial<PluginClient> & ThisType<PluginClient>);

  if (typeof window !== 'undefined' && typeof document !== 'undefined') cleanups.push(...bindFrame(client, emit));
  if (options.applyTheme !== false) applyTheme(context.theme);
  await options.setup?.(client);
  emit('started', {});
  return client;
}

/** Activity, shortcut forwarding and card height, which a frame would otherwise swallow. */
function bindFrame(
  client: PluginClient,
  emit: (event: 'shortcut', press: ShortcutPress) => void,
): (() => void)[] {
  const cleanups: (() => void)[] = [];
  function listen(type: string, handler: (event: any) => void, capture: boolean) {
    window.addEventListener(type, handler, { capture, passive: type !== 'keydown' });
    cleanups.push(() => window.removeEventListener(type, handler, capture));
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
    listen(type, () => client.reportActivity(), true);

  function forward(event: KeyboardEvent, lockOnly: boolean) {
    if (event.isComposing || event.repeat) return;
    const press: ShortcutPress = {
      key: event.key, code: event.code, altKey: event.altKey, ctrlKey: event.ctrlKey,
      metaKey: event.metaKey, shiftKey: event.shiftKey,
    };
    const shortcut = client.context.forwardShortcuts.find(s => pressMatches(press, s));
    if (!shortcut || LOCK_SHORTCUTS.includes(shortcut.toLowerCase()) !== lockOnly) return;
    event.preventDefault();
    emit('shortcut', press);
  }
  // The lock shortcut always wins; the others leave it to the plugin to handle a key first.
  listen('keydown', event => forward(event, true), true);
  listen('keydown', event => { if (!event.defaultPrevented) forward(event, false); }, false);

  if (client.frame.role === 'surface' && client.frame.surface.type === 'card' && typeof ResizeObserver !== 'undefined') {
    document.body.style.margin = '0';
    const observer = new ResizeObserver(() => client.resize(document.body.getBoundingClientRect().height));
    observer.observe(document.body);
    cleanups.push(() => observer.disconnect());
  }
  return cleanups;
}

/** Sets `--hub-*` CSS variables, e.g. `--hub-bg-main` and `--hub-text-primary`. */
function applyTheme(theme: ThemeInfo) {
  if (typeof document === 'undefined') return;
  const { style } = document.documentElement;
  const kebab = (name: string) => name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  for (const [name, value] of Object.entries(theme.tokens)) {
    if (typeof value === 'string') style.setProperty('--hub-' + kebab(name), value);
  }
  style.setProperty('--hub-font-size', theme.fontSize + 'px');
  if (theme.fontFamily) style.setProperty('--hub-font-family', theme.fontFamily);
  style.colorScheme = theme.tokens.isLight ? 'light' : 'dark';
}
