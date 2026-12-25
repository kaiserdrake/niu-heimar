// Protocol v2: the messages between 9hub (host) and a sandboxed plugin frame.
//
// Handshake
//   1. The frame posts `ready` to its parent (targetOrigin "*": a sandboxed frame has no origin).
//   2. The host checks `event.source` is that frame, then posts `connect` with one MessagePort,
//      once. Everything after this goes over the port.
//   3. The host sends `init`. The frame registers its handlers and sends the `started` event.
//      The host sends no request or event before `started`.
// A second `ready` from the same frame means it reloaded: close the channel.

import type { CommandInvocation } from '../commands.js';
import type { Capability } from '../shared.js';
import {
  array, blob, bool, display, identifier, json, line, literal, match, number, object, payload, text,
  type Check,
} from './check.js';
import { LIMITS, type RateClass } from './limits.js';
import type {
  AgentSendInput, AttachmentInfo, CardInput, CardPatch, FrameAddress, FrameContext, ImageInput, Json,
  MessageTarget, NotifyKind, Payload, PromptInput, SessionRef, ShortcutPress, SurfaceType, WindowInput,
  WindowPatch, WindowState,
} from './types.js';

export const PROTOCOL_VERSION = 2;

export interface ReadyMessage { '9hub': 2; type: 'ready' }
export interface ConnectMessage { '9hub': 2; type: 'connect' }
export const readyMessage: ReadyMessage = { '9hub': 2, type: 'ready' };
export const connectMessage: ConnectMessage = { '9hub': 2, type: 'connect' };

function isHandshake(data: unknown, type: string) {
  const message = data as { '9hub'?: unknown; type?: unknown } | null;
  return !!message && typeof message === 'object' && message['9hub'] === 2 && message.type === type;
}
export const isReadyMessage = (data: unknown): data is ReadyMessage => isHandshake(data, 'ready');
export const isConnectMessage = (data: unknown): data is ConnectMessage => isHandshake(data, 'connect');

type Empty = Record<string, never>;

/** Requests a frame sends to 9hub. */
export interface FrameMethods {
  'notify': { params: { message: string; kind?: NotifyKind }; result: Empty };

  'storage.get': { params: { key: string }; result: { value?: Json } };
  'storage.set': { params: { key: string; value: Json }; result: Empty };
  'storage.delete': { params: { key: string }; result: Empty };
  'storage.keys': { params: Empty; result: { keys: string[] } };

  /** Saved per surface instance and returned in `init` after a reload. `null` clears it. */
  'viewState.set': { params: { state: Json }; result: Empty };

  'card.publish': { params: { card: CardInput }; result: Empty };
  'card.update': { params: { id: string; patch: CardPatch }; result: Empty };
  'card.remove': { params: { id: string }; result: Empty };
  'card.clear': { params: Empty; result: Empty };

  'window.open': { params: { window: WindowInput }; result: Empty };
  'window.update': { params: { id: string; patch: WindowPatch }; result: Empty };
  'window.focus': { params: { id: string }; result: Empty };
  'window.minimize': { params: { id: string }; result: Empty };
  /** Never asks `window.beforeClose`. */
  'window.close': { params: { id: string }; result: Empty };
  /** From a window frame, about its own window: ask before the user closes it. */
  'window.setCloseGuard': { params: { enabled: boolean }; result: Empty };

  'attachments.upload': { params: { name: string; mimeType: string; data: Blob }; result: { attachment: AttachmentInfo } };
  /** Only attachments this plugin uploaded or was given. The same rule applies to every attachment id. */
  'attachments.delete': { params: { id: string }; result: Empty };

  /** 9hub adds the text to the prompt; the user sends it. */
  'prompt.attach': { params: PromptInput; result: Empty };
  /** 9hub shows the full text and target and sends only if the user confirms. */
  'agents.send': { params: AgentSendInput & { herdrId: string }; result: { sent: boolean } };

  'file.save': { params: { name: string; data: Blob }; result: { saved: boolean } };
  /** 9hub shows the address and opens it only if the user confirms. */
  'link.open': { params: { url: string }; result: { opened: boolean } };

  /** To the plugin's other frames in the same session. Without `to`, to all of them. */
  'message.send': { params: { data: Payload; to?: MessageTarget }; result: { delivered: number } };
}

/** Requests 9hub sends to a frame. */
export interface HostMethods {
  /** Background frame. */
  'command.run': { params: { commandId: string; invocation: CommandInvocation }; result: Empty };
  /** Background frame. */
  'image.run': { params: { actionId: string; image: ImageInput }; result: Empty };
  /** Background frame. */
  'card.action': { params: { cardId: string; actionId: string }; result: Empty };
  /** The window's own frame, only while its close guard is on. */
  'window.beforeClose': { params: { id: string }; result: { allow: boolean } };
}

export interface HostEvents {
  /** Sent whenever anything in the context changes. */
  'context': { context: FrameContext };
  /** A card's or window's `data` changed. */
  'surface.data': { data: Payload | undefined };
  /** Surface frames: shown or hidden (collapsed card, minimised window). */
  'visibility': { visible: boolean };
  /** Background frame. */
  'window.state': WindowState;
  /** Background frame: the user dismissed a card. */
  'card.dismiss': { cardId: string };
  'message': { data: Payload; from: FrameAddress };
  /** Another frame of this plugin wrote these keys. */
  'storage.changed': { keys: string[] };
  'ping': Empty;
}

/** Events a frame sends to 9hub. */
export interface FrameEvents {
  'started': Empty;
  /** The user is active inside the frame; counts against the idle lock. */
  'activity': Empty;
  'shortcut': ShortcutPress;
  /** Card surfaces: content height in CSS pixels. */
  'resize': { height: number };
  'pong': Empty;
}

export type FrameMethod = keyof FrameMethods;
export type HostMethod = keyof HostMethods;
export type HostEventName = keyof HostEvents;
export type FrameEventName = keyof FrameEvents;

export type ErrorCode =
  | 'bad_request'
  | 'too_large'
  | 'rate_limited'
  | 'capability'
  | 'session'
  | 'not_found'
  | 'gesture'
  | 'unavailable'
  | 'timeout'
  | 'failed';

export interface ProtocolError {
  code: ErrorCode;
  message: string;
}

export class HubError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'HubError';
  }
}

export interface InitMessage {
  v: 2;
  kind: 'init';
  pluginId: string;
  frame: FrameAddress;
  context: FrameContext;
  data?: Payload;
  viewState?: Json;
}

export type RequestMessage<M extends string = string, P = unknown> = {
  v: 2;
  kind: 'request';
  id: number;
  method: M;
  params: P;
  /**
   * The session the call belongs to. A frame stamps the session its handler was started in, and
   * 9hub refuses the request once that is no longer the current session and domain.
   */
  session: SessionRef | null;
};

export type ResponseMessage =
  | { v: 2; kind: 'response'; id: number; ok: true; result: unknown }
  | { v: 2; kind: 'response'; id: number; ok: false; error: ProtocolError };

export type EventMessage<E extends string = string, D = unknown> = {
  v: 2;
  kind: 'event';
  event: E;
  data: D;
  session?: SessionRef | null;
};

export type HostMessage =
  | InitMessage
  | ResponseMessage
  | RequestMessage<HostMethod>
  | EventMessage<HostEventName>;
export type FrameMessage = ResponseMessage | RequestMessage<FrameMethod> | EventMessage<FrameEventName>;

export interface MethodSpec {
  params: Check;
  rate: RateClass;
  capability?: Capability;
  /** Refused without a current session. */
  session?: boolean;
  /** Which frames may call it. Default: any. */
  from?: 'surface' | SurfaceType;
  /** The host asks the user before acting. */
  confirm?: boolean;
  /**
   * The host also requires user activation (a recent click) where the browser reports it, and that
   * the frame is the surface the user is in or a background frame running what they asked for.
   */
  gesture?: boolean;
}

const key = match(/^[^\u0000-\u001f\u007f]+$/, LIMITS.storageKeyLength);
const fileName = match(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\]{1,140}$/, 140);
const icon = literal('sparkles', 'image', 'pencil', 'terminal', 'file', 'check', 'alert', 'puzzle', 'layers');
const herdrId = match(/^[^\u0000-\u001f\u007f]{1,128}$/, 128);
const attachmentIds = array(identifier, LIMITS.attachmentsPerMessage);
const none = object({});

const dataUrl = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const imageSource: Check = (value, path) => {
  const bad = [path + ': expected a raster image Blob, data:image URL or attachment id'];
  if (typeof value === 'string')
    return value.length <= LIMITS.cardImageBytes * 4 / 3 + 40 && dataUrl.test(value) ? [] : bad;
  if (typeof Blob !== 'undefined' && value instanceof Blob)
    return value.size <= LIMITS.cardImageBytes && /^image\/(png|jpeg|webp|gif)$/.test(value.type) ? [] : bad;
  return object({ attachmentId: identifier })(value, path).length ? bad : [];
};

const cardSurface = object(
  { id: identifier },
  { data: payload(LIMITS.frameDataBytes), height: number(0, LIMITS.cardHeightMax) },
);

const cardActions: Check = (value, path) => {
  const errors = array(object(
    { id: identifier, label: display(24) },
    {
      icon: literal('open', 'focus', 'send', 'copy', 'download', 'refresh', 'close'),
      variant: literal('default', 'primary', 'danger'),
      disabled: bool,
    },
  ), LIMITS.cardActions)(value, path);
  if (errors.length) return errors;
  const ids = (value as { id: string }[]).map(action => action.id);
  return new Set(ids).size === ids.length ? [] : [path + ': duplicate action id'];
};

const cardFields: Record<string, Check> = {
  badge: display(24),
  subtitle: display(120),
  icon,
  accent: literal('blue', 'cyan', 'green', 'yellow', 'red', 'purple'),
  status: literal('idle', 'working', 'ready', 'done', 'warning', 'error'),
  statusLabel: display(24),
  placement: literal('inline', 'bottom', 'sticky'),
  pinnable: bool,
  collapsible: bool,
  defaultExpanded: bool,
  dismissible: bool,
  dismissOnPrompt: bool,
  targetHerdrId: herdrId,
  bodyMarkdown: text(LIMITS.cardMarkdownBytes),
  images: array(object(
    { source: imageSource },
    { alt: line(200), caption: line(120), width: number(1, 8192), height: number(1, 8192) },
  ), LIMITS.cardImages),
  meta: array(object({ label: display(40), value: line(120) }), LIMITS.cardMeta),
  actions: cardActions,
  surface: cardSurface,
};

const size = object({ width: number(160, 4000), height: number(120, 4000) });
const headerFields: Record<string, Check> = {
  subtitle: line(120),
  icon,
  badge: line(24),
  badgeTone: literal('muted', 'blue', 'yellow', 'green', 'red'),
};

const httpsUrl: Check = (value, path) => {
  if (typeof value === 'string' && value.length <= LIMITS.urlLength && !/[\u0000-\u0020\u007f]/.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) return [];
    } catch { /* reported below */ }
  }
  return [path + ': expected an https address'];
};

export const FRAME_METHODS: { readonly [M in FrameMethod]: MethodSpec } = {
  'notify': {
    rate: 'notify',
    params: object({ message: display(LIMITS.notifyLength) }, { kind: literal('info', 'success', 'warning', 'error') }),
  },
  'storage.get': { rate: 'storage', capability: 'storage', session: true, params: object({ key }) },
  'storage.set': {
    rate: 'storage', capability: 'storage', session: true,
    params: object({ key, value: json(LIMITS.storageValueBytes) }),
  },
  'storage.delete': { rate: 'storage', capability: 'storage', session: true, params: object({ key }) },
  'storage.keys': { rate: 'storage', capability: 'storage', session: true, params: none },
  'viewState.set': {
    rate: 'storage', session: true, from: 'surface',
    params: object({ state: json(LIMITS.viewStateBytes) }),
  },
  'card.publish': {
    rate: 'card', capability: 'ade:cards', session: true,
    params: object({ card: object({ id: identifier, title: display(80) }, cardFields) }),
  },
  'card.update': {
    rate: 'card', capability: 'ade:cards', session: true,
    params: object({ id: identifier, patch: object({}, { title: display(80), ...cardFields }) }),
  },
  'card.remove': { rate: 'card', capability: 'ade:cards', session: true, params: object({ id: identifier }) },
  'card.clear': { rate: 'card', capability: 'ade:cards', session: true, params: none },
  'window.open': {
    rate: 'window', capability: 'windows', session: true,
    params: object({ window: object(
      { id: identifier, surfaceId: identifier, title: display(80) },
      { ...headerFields, defaultSize: size, minSize: size, minimized: bool, data: payload(LIMITS.frameDataBytes) },
    ) }),
  },
  'window.update': {
    rate: 'window', capability: 'windows', session: true,
    params: object({
      id: identifier,
      patch: object({}, { title: display(80), ...headerFields, data: payload(LIMITS.frameDataBytes) }),
    }),
  },
  'window.focus': { rate: 'window', capability: 'windows', session: true, params: object({ id: identifier }) },
  'window.minimize': { rate: 'window', capability: 'windows', session: true, params: object({ id: identifier }) },
  'window.close': { rate: 'window', capability: 'windows', session: true, params: object({ id: identifier }) },
  'window.setCloseGuard': {
    rate: 'window', capability: 'windows', session: true, from: 'window',
    params: object({ enabled: bool }),
  },
  'attachments.upload': {
    rate: 'upload', capability: 'attachments', session: true,
    params: object({
      name: fileName,
      mimeType: match(/^$|^[\w.+-]+\/[\w.+-]+(?:;\s*charset=[\w-]+)?$/, 100),
      data: blob(LIMITS.blobBytes),
    }),
  },
  'attachments.delete': {
    rate: 'default', capability: 'attachments', session: true,
    params: object({ id: identifier }),
  },
  'prompt.attach': {
    rate: 'prompt', capability: 'prompt:attach', session: true,
    params: object({}, {
      text: text(LIMITS.promptTextBytes), attachmentIds, targetHerdrId: herdrId, focusPrompt: bool,
    }),
  },
  'agents.send': {
    rate: 'agent', capability: 'agents:send', session: true, confirm: true,
    params: object(
      { herdrId, message: text(LIMITS.agentMessageBytes, { empty: false }) },
      { attachmentIds, skillSlug: identifier },
    ),
  },
  'file.save': {
    rate: 'user', gesture: true, capability: 'files:save',
    params: object({ name: fileName, data: blob(LIMITS.blobBytes) }),
  },
  'link.open': {
    rate: 'user', gesture: true, confirm: true, capability: 'links:open', params: object({ url: httpsUrl }),
  },
  'message.send': {
    rate: 'message',
    params: object(
      { data: payload(LIMITS.frameDataBytes) },
      { to: object({}, { role: literal('background'), surface: identifier, instance: identifier }) },
    ),
  },
};

export const FRAME_EVENTS: { readonly [E in FrameEventName]: { rate: RateClass; data: Check; from?: 'surface' | SurfaceType } } = {
  'started': { rate: 'default', data: none },
  'activity': { rate: 'activity', data: none },
  'shortcut': {
    rate: 'shortcut',
    data: object({
      key: match(/^[^\u0000-\u001f]{1,32}$/, 32), code: line(32),
      altKey: bool, ctrlKey: bool, metaKey: bool, shiftKey: bool,
    }),
  },
  'resize': { rate: 'resize', from: 'card', data: object({ height: number(0, 100_000) }) },
  'pong': { rate: 'default', data: none },
};
