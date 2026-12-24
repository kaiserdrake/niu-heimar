// The host's checks on everything a frame sends: shape, size, rate, capability, frame and session.

import { matchSlashCommand } from '../commands.js';
import { measurePayload } from './check.js';
import { LIMITS, RATE_LIMITS, type RateClass } from './limits.js';
import {
  FRAME_EVENTS, FRAME_METHODS, type ErrorCode, type FrameEventName, type FrameEvents, type FrameMethod,
  type FrameMethods, type ProtocolError,
} from './protocol.js';
import { pressMatches, shortcutPress } from './shortcuts.js';
import type { FrameAddress, PluginManifestV2, SessionRef, SurfaceType } from './types.js';

export interface RateLimiter {
  /** Takes one token from the class and from the overall bucket. */
  allow(rate: RateClass): boolean;
}

/** Share one limiter between all frames of a plugin so that opening frames does not add quota. */
export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const buckets = new Map<RateClass, { tokens: number; at: number }>();
  function refill(rate: RateClass) {
    const { burst, perSecond } = RATE_LIMITS[rate];
    const time = now();
    const bucket = buckets.get(rate) ?? { tokens: burst, at: time };
    bucket.tokens = Math.min(burst, bucket.tokens + Math.max(0, time - bucket.at) / 1000 * perSecond);
    bucket.at = time;
    buckets.set(rate, bucket);
    return bucket;
  }
  return {
    allow(rate) {
      const all = refill('all');
      const own = refill(rate);
      if (all.tokens < 1 || own.tokens < 1) return false;
      all.tokens -= 1;
      own.tokens -= 1;
      return true;
    },
  };
}

export type GatedRequest = {
  [M in FrameMethod]: { ok: true; id: number; method: M; params: FrameMethods[M]['params']; session: SessionRef | null }
}[FrameMethod];
export type GateResult =
  | GatedRequest
  /** `id` is absent when the message was too broken to answer. */
  | { ok: false; id?: number; error: ProtocolError };

export type GatedEvent = {
  [E in FrameEventName]: { ok: true; event: E; data: FrameEvents[E] }
}[FrameEventName];

export interface GateOptions {
  manifest: PluginManifestV2;
  frame: FrameAddress;
  /** For requests. Events are always limited per frame. */
  limiter?: RateLimiter;
}

export interface GateState {
  session: SessionRef | null;
  forwardShortcuts: readonly string[];
}

export function createRequestGate({ manifest, frame, limiter = createRateLimiter() }: GateOptions) {
  const eventLimiter = createRateLimiter();
  const capabilities = new Set(manifest.capabilities);
  const surfaces = manifest.surfaces ?? [];
  const surfaceOf = (type: SurfaceType, id: string) => surfaces.some(s => s.type === type && s.id === id);
  const fromAllowed = (from: 'surface' | SurfaceType | undefined) =>
    !from || frame.role === 'surface' && (from === 'surface' || frame.surface.type === from);

  function request(message: unknown, state: GateState): GateResult {
    const raw = message as Record<string, unknown> | null;
    const id = raw && typeof raw.id === 'number' && Number.isSafeInteger(raw.id) ? raw.id : undefined;
    const refuse = (code: ErrorCode, text: string): GateResult =>
      ({ ok: false, id, error: { code, message: text.slice(0, 300) } });

    if (!raw || raw.v !== 2 || raw.kind !== 'request' || id === undefined) return refuse('bad_request', 'Not a request');
    const method = raw.method as FrameMethod;
    if (typeof method !== 'string' || !Object.hasOwn(FRAME_METHODS, method))
      return refuse('bad_request', 'Unknown method');
    const spec = FRAME_METHODS[method];
    // Count before the costlier checks, so that junk is limited too.
    if (!limiter.allow(spec.rate)) return refuse('rate_limited', 'Too many requests: ' + method);
    if (spec.capability && !capabilities.has(spec.capability))
      return refuse('capability', 'Undeclared capability: ' + spec.capability);
    if (!fromAllowed(spec.from)) return refuse('bad_request', method + ' is not available in this frame');

    const claimed = raw.session as SessionRef | null | undefined;
    const current = state.session;
    if (claimed != null && (!current || claimed.id !== current.id || claimed.domain !== current.domain))
      return refuse('session', 'Session changed or unavailable');
    if (spec.session && (!claimed || !current)) return refuse('session', 'No active session');
    if (current && spec.session && !manifest.domains.includes(current.domain))
      return refuse('session', 'Plugin is not available in this domain');

    const measured = measurePayload(raw.params, { jsonBytes: LIMITS.requestJsonBytes, blobBytes: LIMITS.blobBytes });
    if ('error' in measured) return refuse(measured.error === 'too large' ? 'too_large' : 'bad_request', measured.error);
    const errors = spec.params(raw.params, 'params');
    if (errors.length) {
      return refuse(errors[0].endsWith('too large') ? 'too_large' : 'bad_request', errors.join('; '));
    }

    const params = raw.params as any;
    if (method === 'agents.send' && params.skillSlug !== undefined && !capabilities.has('skills:read'))
      return refuse('capability', 'Undeclared capability: skills:read');
    const card = method === 'card.publish' ? params.card : method === 'card.update' ? params.patch : undefined;
    if (card?.surface && !surfaceOf('card', card.surface.id)) return refuse('not_found', 'Unknown card surface');
    if (method === 'window.open' && !surfaceOf('window', params.window.surfaceId))
      return refuse('not_found', 'Unknown window surface');
    if (method === 'message.send' && params.to?.surface !== undefined && !surfaces.some(s => s.id === params.to.surface))
      return refuse('not_found', 'Unknown surface');

    return { ok: true, id, method, params, session: claimed ?? null } as GatedRequest;
  }

  /** Returns null for anything the host should drop. */
  function event(message: unknown, state: GateState): GatedEvent | null {
    const raw = message as Record<string, unknown> | null;
    if (!raw || raw.v !== 2 || raw.kind !== 'event') return null;
    const name = raw.event as FrameEventName;
    if (typeof name !== 'string' || !Object.hasOwn(FRAME_EVENTS, name)) return null;
    const spec = FRAME_EVENTS[name];
    // Lifecycle replies are never limited: dropping one would stop a healthy frame.
    if (name !== 'started' && name !== 'pong' && !eventLimiter.allow(spec.rate)) return null;
    if (!fromAllowed(spec.from)) return null;
    if ('error' in measurePayload(raw.data, { jsonBytes: 1024 }) || spec.data(raw.data, 'data').length) return null;
    // A frame cannot press any key it likes: only the shortcuts it was told to forward.
    if (name === 'shortcut') {
      const shortcut = state.forwardShortcuts.find(s => pressMatches(raw.data as FrameEvents['shortcut'], s));
      return shortcut ? { ok: true, event: name, data: shortcutPress(shortcut) } : null;
    }
    return { ok: true, event: name, data: raw.data } as GatedEvent;
  }

  return { request, event };
}

/** The plugin's command that the prompt or palette text names, or null. */
export function matchManifestCommand(manifest: PluginManifestV2, input: string) {
  return matchSlashCommand(input, manifest.commands ?? []);
}
