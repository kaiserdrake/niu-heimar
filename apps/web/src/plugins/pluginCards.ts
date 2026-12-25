import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type {
  AdeCardImage,
  AdeCardInput,
  AdeCardPatch,
  AdeCardPlacement,
  DomainName,
} from '@9hub/plugin-sdk';
import type { CardInput } from '@9hub/plugin-sdk/v2';

export const MAX_CARDS_PER_PLUGIN = 5;
export const MAX_CARDS_PER_SESSION = 12;
export const MAX_DATA_IMAGE_BYTES = 2 * 1024 * 1024;

export interface PluginCardOwner {
  pluginId: string;
  sessionId: string;
  domain: DomainName;
}

/** What only a card of an installed plugin (protocol v2) carries. */
export interface InstalledCardInfo {
  pluginName: string;
  /** What the plugin sent, with later updates merged in. */
  input: CardInput;
  onDismiss(): void;
}

export interface PluginCardRecord {
  key: string;
  pluginId: string;
  sessionId: string;
  domain: DomainName;
  card: AdeCardInput;
  placement: AdeCardPlacement;
  userPinned?: boolean;
  anchorBlockId?: string;
  /** The `dismissOnReply` agent has been seen working since the card was published. */
  replyStarted?: boolean;
  /** Hidden by a prompt that is still being sent. */
  dismissing?: boolean;
  /** Set for installed plugins: the card is drawn with their limits. */
  installed?: InstalledCardInfo;
  createdAt: number;
  updatedAt: number;
}

export interface PluginCardFilter {
  sessionId?: string;
  domain?: DomainName;
  pluginIds?: ReadonlySet<string>;
}

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

function estimateBase64Bytes(b64: string): number {
  const clean = b64.replace(/\s+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/**
 * Validates plugin card image URLs to prevent external beacons, SVG script payloads,
 * or cross-session attachment access.
 * Allowed:
 * - `data:image/(png|jpeg|jpg|webp|gif);base64,...` (<= 2 MB)
 * - `blob:` (same-origin when running in a browser)
 */
export function validatePluginImageSrc(src: string, _sessionId?: string): boolean {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (trimmed.startsWith('data:')) {
    const match = DATA_IMAGE_RE.exec(trimmed);
    if (!match) return false;
    return estimateBase64Bytes(match[2]) <= MAX_DATA_IMAGE_BYTES;
  }

  if (trimmed.startsWith('blob:')) {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      const rest = trimmed.slice('blob:'.length);
      if (rest.startsWith('http://') || rest.startsWith('https://')) {
        return rest.startsWith(window.location.origin + '/');
      }
    }
    return true;
  }

  return false;
}

export function sanitizePluginImages(
  images: readonly AdeCardImage[] | undefined,
  sessionId: string,
): AdeCardImage[] | undefined {
  if (!images) return undefined;
  const safe = images
    .filter((img) => img && validatePluginImageSrc(img.src, sessionId))
    .map((img) => ({ ...img, src: img.src.trim() }));
  return safe.length > 0 ? safe : [];
}

export function pluginCardKey(pluginId: string, sessionId: string, id: string): string {
  return `${pluginId}:${sessionId}:${id}`;
}

let cards: PluginCardRecord[] = [];
const listeners = new Set<() => void>();

function setCards(next: PluginCardRecord[]): void {
  cards = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PluginCardRecord[] {
  return cards;
}

function enforceCardinality(
  list: PluginCardRecord[],
  pluginId: string,
  sessionId: string,
): PluginCardRecord[] {
  let next = list;

  // Enforce per-plugin per-session cap by evicting the oldest card for this plugin in this session.
  const pluginCards = next.filter((c) => c.pluginId === pluginId && c.sessionId === sessionId);
  if (pluginCards.length >= MAX_CARDS_PER_PLUGIN) {
    const evictCount = pluginCards.length - MAX_CARDS_PER_PLUGIN + 1;
    const toEvict = new Set(pluginCards.slice(0, evictCount).map((c) => c.key));
    next = next.filter((c) => !toEvict.has(c.key));
  }

  // Enforce total per-session cap by evicting the oldest card in this session.
  const sessionCards = next.filter((c) => c.sessionId === sessionId);
  if (sessionCards.length >= MAX_CARDS_PER_SESSION) {
    const evictCount = sessionCards.length - MAX_CARDS_PER_SESSION + 1;
    const toEvict = new Set(sessionCards.slice(0, evictCount).map((c) => c.key));
    next = next.filter((c) => !toEvict.has(c.key));
  }

  return next;
}

export function publishPluginCard(
  owner: PluginCardOwner,
  input: AdeCardInput,
  opts?: { anchorBlockId?: string; installed?: InstalledCardInfo },
): PluginCardRecord {
  const key = pluginCardKey(owner.pluginId, owner.sessionId, input.id);
  const now = Date.now();
  const placement: AdeCardPlacement = input.placement ?? 'bottom';
  const sanitizedCard: AdeCardInput = {
    ...input,
    placement,
    images: sanitizePluginImages(input.images, owner.sessionId),
  };

  const existingIdx = cards.findIndex((c) => c.key === key);
  if (existingIdx !== -1) {
    const existing = cards[existingIdx];
    const preserveUserPin = Boolean(existing.userPinned) && placement !== 'inline';
    const nextPlacement: AdeCardPlacement = preserveUserPin ? existing.placement : placement;
    const transitioningToInline = nextPlacement === 'inline' && existing.placement !== 'inline';
    const updated: PluginCardRecord = {
      ...existing,
      installed: opts?.installed,
      replyStarted: false,
      dismissing: false,
      card: { ...sanitizedCard, placement: nextPlacement },
      placement: nextPlacement,
      userPinned: nextPlacement === 'inline' ? false : existing.userPinned,
      anchorBlockId:
        nextPlacement === 'inline'
          ? (transitioningToInline ? opts?.anchorBlockId : existing.anchorBlockId ?? opts?.anchorBlockId)
          : undefined,
      updatedAt: now,
    };
    const next = [...cards];
    next[existingIdx] = updated;
    setCards(next);
    return updated;
  }

  const record: PluginCardRecord = {
    key,
    pluginId: owner.pluginId,
    sessionId: owner.sessionId,
    domain: owner.domain,
    card: sanitizedCard,
    placement,
    anchorBlockId: placement === 'inline' ? opts?.anchorBlockId : undefined,
    installed: opts?.installed,
    createdAt: now,
    updatedAt: now,
  };
  const trimmed = enforceCardinality(cards, owner.pluginId, owner.sessionId);
  setCards([...trimmed, record]);
  return record;
}

export function updatePluginCard(
  owner: Pick<PluginCardOwner, 'pluginId' | 'sessionId'>,
  id: string,
  patch: AdeCardPatch,
  opts?: { anchorBlockId?: string },
): PluginCardRecord | null {
  const key = pluginCardKey(owner.pluginId, owner.sessionId, id);
  const idx = cards.findIndex((c) => c.key === key);
  if (idx === -1) return null;

  const existing = cards[idx];
  const preserveUserPin =
    Boolean(existing.userPinned) && patch.placement !== undefined && patch.placement !== 'inline';
  const nextPlacement: AdeCardPlacement = preserveUserPin
    ? existing.placement
    : (patch.placement ?? existing.placement);
  const transitioningToInline = nextPlacement === 'inline' && existing.placement !== 'inline';
  const nextCard: AdeCardInput = {
    ...existing.card,
    ...patch,
    id: existing.card.id,
    placement: nextPlacement,
    images:
      patch.images !== undefined
        ? sanitizePluginImages(patch.images, owner.sessionId)
        : existing.card.images,
  };

  const updated: PluginCardRecord = {
    ...existing,
    card: nextCard,
    placement: nextPlacement,
    userPinned: nextPlacement === 'inline' ? false : existing.userPinned,
    anchorBlockId:
      nextPlacement === 'inline'
        ? (transitioningToInline ? opts?.anchorBlockId : existing.anchorBlockId ?? opts?.anchorBlockId)
        : undefined,
    updatedAt: Date.now(),
  };

  const next = [...cards];
  next[idx] = updated;
  setCards(next);
  return updated;
}

export function setPluginCardPlacement(
  owner: Pick<PluginCardOwner, 'pluginId' | 'sessionId'>,
  id: string,
  placement: AdeCardPlacement,
  opts?: { anchorBlockId?: string },
): PluginCardRecord | null {
  const key = pluginCardKey(owner.pluginId, owner.sessionId, id);
  const idx = cards.findIndex((c) => c.key === key);
  if (idx === -1) return null;

  const existing = cards[idx];
  const transitioningToInline = placement === 'inline' && existing.placement !== 'inline';
  const updated: PluginCardRecord = {
    ...existing,
    card: { ...existing.card, placement },
    placement,
    userPinned: placement !== 'inline',
    anchorBlockId:
      placement === 'inline'
        ? (transitioningToInline ? opts?.anchorBlockId : existing.anchorBlockId ?? opts?.anchorBlockId)
        : undefined,
    updatedAt: Date.now(),
  };

  const next = [...cards];
  next[idx] = updated;
  setCards(next);
  return updated;
}

export function removePluginCard(
  owner: Pick<PluginCardOwner, 'pluginId' | 'sessionId'>,
  id: string,
): boolean {
  const key = pluginCardKey(owner.pluginId, owner.sessionId, id);
  const next = cards.filter((c) => c.key !== key);
  if (next.length === cards.length) return false;
  setCards(next);
  return true;
}

export function clearPluginCards(pluginId: string, sessionId?: string): void {
  const next = cards.filter((c) =>
    sessionId !== undefined
      ? !(c.pluginId === pluginId && c.sessionId === sessionId)
      : c.pluginId !== pluginId,
  );
  if (next.length !== cards.length) setCards(next);
}

export function clearSessionPluginCards(sessionId: string): void {
  const next = cards.filter((c) => c.sessionId !== sessionId);
  if (next.length !== cards.length) setCards(next);
}

export function clearPluginCardsForPlugin(pluginId: string, domain?: DomainName): void {
  const next = cards.filter((c) =>
    domain !== undefined
      ? !(c.pluginId === pluginId && c.domain === domain)
      : c.pluginId !== pluginId,
  );
  if (next.length !== cards.length) setCards(next);
}

/**
 * Removes `dismissOnReply` cards whose agent has answered: it was working and is now idle or done.
 * A blocked or failed agent keeps its card, as the request is not answered yet.
 */
export function settleReplyCards(agents: readonly { herdr_id: string; status: string }[]): void {
  let changed = false;
  const next = cards.flatMap((record) => {
    const { dismissOnReply, targetHerdrId } = record.card;
    if (!dismissOnReply || !targetHerdrId) return [record];
    const status = agents.find((a) => a.herdr_id === targetHerdrId)?.status;
    if (status === 'working' && !record.replyStarted) {
      changed = true;
      return [{ ...record, replyStarted: true }];
    }
    if (record.replyStarted && (status === 'idle' || status === 'done')) {
      changed = true;
      return [];
    }
    return [record];
  });
  if (changed) setCards(next);
}

/**
 * Hides the `dismissOnPrompt` cards that a prompt to this agent closes, as soon as it is submitted.
 * The send can take as long as the agent's reply, so it is not waited for. Call the returned function
 * with its outcome: a sent prompt closes the cards as their close button would, a failed one shows them
 * again. A card published or pinned meanwhile stays.
 */
export function hidePromptCards(sessionId: string, herdrId: string, isLead: boolean): (sent: boolean) => void {
  const keys = new Set(cards
    .filter(({ sessionId: s, card, placement, dismissing }) => s === sessionId && !dismissing
      && card.dismissOnPrompt && placement !== 'sticky'
      // A card without a target is shown under the Lead.
      && (card.targetHerdrId ? card.targetHerdrId === herdrId : isLead))
    .map((record) => record.key));
  if (keys.size) setCards(cards.map((r) => keys.has(r.key) ? { ...r, dismissing: true } : r));
  return (sent) => {
    const hidden = cards.filter((r) => keys.has(r.key) && r.dismissing);
    if (!hidden.length) return;
    const gone = sent ? hidden.filter((r) => r.card.dismissOnPrompt && r.placement !== 'sticky') : [];
    setCards(cards.filter((r) => !gone.includes(r))
      .map((r) => hidden.includes(r) ? { ...r, dismissing: false } : r));
    for (const record of gone) {
      try {
        record.installed?.onDismiss();
        record.card.onDismiss?.();
      } catch {
        // A plugin's handler must not turn a sent prompt into a failed one.
      }
    }
  };
}

function filterCards(list: PluginCardRecord[], filter?: PluginCardFilter): PluginCardRecord[] {
  return list.filter((c) => {
    if (c.dismissing) return false;
    if (!filter) return true;
    if (filter.sessionId !== undefined && c.sessionId !== filter.sessionId) return false;
    if (filter.domain !== undefined && c.domain !== filter.domain) return false;
    if (filter.pluginIds !== undefined && !filter.pluginIds.has(c.pluginId)) return false;
    return true;
  });
}

export function getPluginCards(filter?: PluginCardFilter): PluginCardRecord[] {
  return filterCards(cards, filter);
}

/** Runs `settleReplyCards` whenever the agents or the cards change. */
export function useReplyCardSettling(agents: readonly { herdr_id: string; status: string }[]): void {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => settleReplyCards(agents), [agents, all]);
}

export function usePluginCards(filter?: PluginCardFilter): PluginCardRecord[] {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  const sessionId = filter?.sessionId;
  const domain = filter?.domain;
  const pluginIds = filter?.pluginIds;
  return useMemo(
    () => filterCards(all, { sessionId, domain, pluginIds }),
    [all, sessionId, domain, pluginIds],
  );
}
