// 9hub's end of one frame's channel. The web app supplies the UI behind each method.

import { utf8Bytes } from './check.js';
import { createRequestGate, type GatedEvent, type RateLimiter } from './gate.js';
import { LIMITS, TIMEOUTS } from './limits.js';
import {
  FRAME_METHODS, HubError, type ErrorCode, type FrameMethod, type FrameMethods, type HostEventName,
  type HostEvents, type HostMethod, type HostMethods, type ProtocolError,
} from './protocol.js';
import type { FrameAddress, FrameContext, Json, Payload, PluginManifestV2, SessionRef } from './types.js';

/** The part of a MessagePort both ends use. */
export interface PortLike {
  postMessage(message: unknown): void;
  onmessage: ((event: any) => void) | null;
  start?(): void;
  close(): void;
}

export interface HandlerContext {
  frame: FrameAddress;
  session: SessionRef | null;
  /** Call again after waiting for the user: throws if the session or domain has changed. */
  assertSession(): void;
}

export type HostHandlers = {
  [M in FrameMethod]: (
    params: FrameMethods[M]['params'],
    context: HandlerContext,
  ) => FrameMethods[M]['result'] | Promise<FrameMethods[M]['result']>;
};

export interface HostEndpointOptions {
  port: PortLike;
  manifest: PluginManifestV2;
  frame: FrameAddress;
  /**
   * Read on every message, so it must return the current values. For a surface frame, report a
   * null session (or close the frame) once the session it was opened in is no longer current.
   */
  context: () => FrameContext;
  /** Throw HubError to choose the error code. Handlers for `confirm` methods ask the user. */
  handlers: HostHandlers;
  data?: Payload;
  viewState?: Json;
  limiter?: RateLimiter;
  onEvent?: (event: GatedEvent) => void;
  onRefused?: (error: ProtocolError) => void;
  /** When set, the endpoint pings the frame and reports one that stops answering. */
  onUnresponsive?: () => void;
  timeouts?: Partial<Record<keyof typeof TIMEOUTS, number>>;
}

export interface HostEndpoint {
  /** Resolves when the frame has registered its handlers; rejects if it does not in time. */
  readonly started: Promise<void>;
  request<M extends HostMethod>(
    method: M, params: HostMethods[M]['params'], session: SessionRef | null,
  ): Promise<HostMethods[M]['result']>;
  emit<E extends HostEventName>(event: E, data: HostEvents[E], session?: SessionRef | null): void;
  /** Sends the current context to the frame. */
  updateContext(): void;
  close(): void;
}

/** Throws before a write would take a plugin over its storage quota in one domain. */
export function assertStorageQuota(current: ReadonlyMap<string, unknown>, key: string, value: unknown) {
  const bytes = (k: string, v: unknown) => utf8Bytes(k) + utf8Bytes(JSON.stringify(v) ?? '');
  if (!current.has(key) && current.size >= LIMITS.storageKeys) throw new HubError('too_large', 'Too many stored keys');
  let total = bytes(key, value);
  for (const [other, stored] of current) if (other !== key) total += bytes(other, stored);
  if (total > LIMITS.storageTotalBytes) throw new HubError('too_large', 'Plugin storage is full');
}

export interface ByteBudget {
  /** Reserves `bytes`, or throws HubError. Call the result to give them back. */
  take(bytes: number): () => void;
}

/** At most `limit` bytes in each window of `windowMs`, starting with the first use. */
export function createByteBudget(limit: number, windowMs: number, now: () => number = Date.now): ByteBudget {
  let start = -Infinity;
  let used = 0;
  return {
    take(bytes) {
      const time = now();
      if (time - start >= windowMs) {
        start = time;
        used = 0;
      }
      if (used + bytes > limit) throw new HubError('rate_limited', 'The plugin has uploaded too much for now');
      used += bytes;
      const window = start;
      return () => { if (window === start) used -= bytes; };
    },
  };
}

const sameSession = (a: SessionRef | null, b: SessionRef | null) => a?.id === b?.id && a?.domain === b?.domain;

export function createHostEndpoint(options: HostEndpointOptions): HostEndpoint {
  const { port, manifest, frame, handlers } = options;
  const timeouts = { ...TIMEOUTS, ...options.timeouts };
  const gate = createRequestGate({ manifest, frame, limiter: options.limiter });
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let nextId = 0;
  let inFlight = 0;
  let confirming = 0;
  let closed = false;
  let unanswered = 0;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  let markStarted!: () => void;
  let failStart!: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => { markStarted = resolve; failStart = reject; });
  started.catch(() => {});
  const startTimer = setTimeout(() => failStart(new HubError('timeout', 'The plugin did not start')), timeouts.startMs);

  function send(message: Record<string, unknown>) {
    if (!closed) port.postMessage(message);
  }
  function respond(id: number, outcome: { result: unknown } | { error: ProtocolError }) {
    send('error' in outcome
      ? { v: 2, kind: 'response', id, ok: false, error: outcome.error }
      : { v: 2, kind: 'response', id, ok: true, result: outcome.result });
  }
  function refuse(id: number | undefined, error: ProtocolError) {
    options.onRefused?.(error);
    if (id !== undefined) respond(id, { error });
  }

  async function handleRequest(message: unknown) {
    const context = options.context();
    const request = gate.request(message, context);
    if (!request.ok) return refuse(request.id, request.error);
    const { id, method, params, session } = request;
    const confirm = !!FRAME_METHODS[method].confirm;
    if (inFlight >= LIMITS.pendingRequests) return refuse(id, { code: 'rate_limited', message: 'Too many pending requests' });
    // One question to the user at a time.
    if (confirm && confirming) return refuse(id, { code: 'unavailable', message: 'Waiting for the user' });
    inFlight++;
    if (confirm) confirming++;
    try {
      const handler = handlers[method] as (p: unknown, c: HandlerContext) => unknown;
      const result = await handler(params, {
        frame,
        session,
        assertSession() {
          if (closed || session && !sameSession(session, options.context().session))
            throw new HubError('session', 'Session changed or unavailable');
        },
      });
      respond(id, { result: result ?? {} });
    } catch (error) {
      const code: ErrorCode = error instanceof HubError ? error.code : 'failed';
      respond(id, { error: { code, message: error instanceof Error ? error.message.slice(0, 300) : 'Failed' } });
    } finally {
      inFlight--;
      if (confirm) confirming--;
    }
  }

  function handleResponse(message: any) {
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.ok === true) waiter.resolve(message.result);
    else waiter.reject(new HubError('failed', String(message.error?.message ?? 'The plugin failed').slice(0, 300)));
  }

  port.onmessage = ({ data }) => {
    if (closed || !data || typeof data !== 'object') return;
    if (data.kind === 'request') return void handleRequest(data);
    if (data.kind === 'response') return handleResponse(data);
    const event = gate.event(data, options.context());
    if (!event) return;
    if (event.event === 'started') {
      clearTimeout(startTimer);
      markStarted();
    } else if (event.event === 'pong') unanswered = 0;
    options.onEvent?.(event);
  };
  port.start?.();

  send({
    v: 2, kind: 'init', pluginId: manifest.id, frame, context: options.context(),
    data: options.data, viewState: options.viewState,
  });

  if (options.onUnresponsive) {
    // Counting pings rather than elapsed time survives timer throttling in background tabs.
    const allowed = Math.ceil(timeouts.pongTimeoutMs / timeouts.pingIntervalMs);
    heartbeat = setInterval(() => {
      if (unanswered++ >= allowed) {
        clearInterval(heartbeat);
        options.onUnresponsive?.();
      } else send({ v: 2, kind: 'event', event: 'ping', data: {} });
    }, timeouts.pingIntervalMs);
  }

  return {
    started,
    async request(method, params, session) {
      await started;
      if (closed) throw new HubError('unavailable', 'The plugin frame is closed');
      const id = ++nextId;
      const ms = method === 'window.beforeClose' ? timeouts.beforeCloseMs : timeouts.requestMs;
      return new Promise((resolve, reject) => {
        const expire = () => {
          const waiter = pending.get(id);
          if (!waiter) return;
          // Time spent waiting for the user does not count against the plugin.
          if (confirming) { waiter.timer = setTimeout(expire, ms); return; }
          pending.delete(id);
          reject(new HubError('timeout', 'The plugin did not answer: ' + method));
        };
        // Only an explicit `false` keeps a window open; the rest of a reply is not trusted.
        const accept = method === 'window.beforeClose'
          ? (result: any) => resolve({ allow: result?.allow !== false } as never)
          : resolve;
        pending.set(id, { resolve: accept, reject, timer: setTimeout(expire, ms) });
        send({ v: 2, kind: 'request', id, method, params, session });
      });
    },
    emit(event, data, session) {
      void started.then(() => send({ v: 2, kind: 'event', event, data, session }), () => {});
    },
    updateContext() {
      void started.then(() => send({ v: 2, kind: 'event', event: 'context', data: { context: options.context() } }), () => {});
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(startTimer);
      clearInterval(heartbeat);
      failStart(new HubError('unavailable', 'The plugin frame is closed'));
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new HubError('unavailable', 'The plugin frame is closed'));
      }
      pending.clear();
      port.onmessage = null;
      port.close();
    },
  };
}
