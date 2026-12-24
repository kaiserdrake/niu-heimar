// Turns the data of an installed plugin's card into the record 9hub draws.

import type { AdeCardInput } from '@9hub/plugin-sdk';
import {
  HubError, LIMITS, type CardImage, type CardInput, type CardPatch, type SessionRef,
} from '@9hub/plugin-sdk/v2';
import type { ChatAttachment } from '../../types';
import {
  clearPluginCards, getPluginCards, pluginCardKey, publishPluginCard, removePluginCard,
} from '../pluginCards';

export interface CardEnv {
  pluginId: string;
  pluginName: string;
  attachment(session: SessionRef, id: string): ChatAttachment | undefined;
  onAction(session: SessionRef, cardId: string, actionId: string): Promise<void>;
  onDismiss(session: SessionRef, cardId: string): void;
  fetch?: typeof fetch;
}

export interface CardOps {
  publish(session: SessionRef, card: CardInput, assertSession?: () => void): Promise<void>;
  update(session: SessionRef, id: string, patch: CardPatch, assertSession?: () => void): Promise<void>;
  remove(session: SessionRef, id: string): Promise<void>;
  clear(session: SessionRef): Promise<void>;
}

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return 'data:' + blob.type + ';base64,' + btoa(binary);
}

export function createCardOps(env: CardEnv): CardOps {
  // In order: reading an image takes a while, and a later change must not be overtaken.
  let queue: Promise<unknown> = Promise.resolve();
  function inOrder<T>(task: () => T | Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  }

  async function imageSource(session: SessionRef, source: CardImage['source']): Promise<string> {
    if (typeof source === 'string') return source;
    if (source instanceof Blob) return dataUrl(source);
    const record = env.attachment(session, source.attachmentId);
    if (!record) throw new HubError('not_found', 'Unknown attachment');
    const response = await (env.fetch ?? fetch)(record.url);
    if (!response.ok) throw new HubError('not_found', 'The attachment cannot be read');
    const blob = await response.blob();
    if (blob.size > LIMITS.cardImageBytes || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type))
      throw new HubError('too_large', 'A card image must be a raster image of at most 2 MB');
    return dataUrl(blob);
  }

  async function show(
    session: SessionRef, input: CardInput, images: AdeCardInput['images'], assertSession?: () => void,
  ) {
    const drawn = images ?? (input.images && await Promise.all(input.images.map(
      async ({ source, ...rest }) => ({ ...rest, src: await imageSource(session, source) }))));
    assertSession?.();
    const { surface: _surface, images: _images, actions, ...fields } = input;
    const card: AdeCardInput = {
      ...fields,
      images: drawn,
      actions: actions?.map(action => ({ ...action, onClick: () => env.onAction(session, input.id, action.id) })),
    };
    publishPluginCard({ pluginId: env.pluginId, sessionId: session.id, domain: session.domain }, card, {
      installed: { pluginName: env.pluginName, input, onDismiss: () => env.onDismiss(session, input.id) },
    });
  }

  const owner = (session: SessionRef) => ({ pluginId: env.pluginId, sessionId: session.id });

  return {
    publish: (session, card, assertSession) => inOrder(() => show(session, card, undefined, assertSession)),
    update: (session, id, patch, assertSession) => inOrder(async () => {
      const key = pluginCardKey(env.pluginId, session.id, id);
      const existing = getPluginCards({ sessionId: session.id }).find(record => record.key === key);
      if (!existing?.installed) throw new HubError('not_found', 'Unknown card');
      const input: CardInput = { ...existing.installed.input, ...patch, id };
      // A card cannot lose its title.
      input.title ??= existing.installed.input.title;
      // Unchanged images are not read again.
      await show(session, input, 'images' in patch ? undefined : existing.card.images, assertSession);
    }),
    remove: (session, id) => inOrder(() => { removePluginCard(owner(session), id); }),
    clear: session => inOrder(() => clearPluginCards(env.pluginId, session.id)),
  };
}
