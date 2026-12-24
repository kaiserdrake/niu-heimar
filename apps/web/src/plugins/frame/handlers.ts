// What 9hub does for each request of a frame. The SDK gate has already checked shape, size, rate,
// capability, session and domain; here are the checks it cannot make.

import {
  assertStorageQuota, HubError, type AgentTarget, type AttachmentInfo, type DomainName, type HostHandlers,
  type Json, type MessageTarget, type NotifyKind, type Payload, type SessionRef, type SkillRecord,
} from '@9hub/plugin-sdk/v2';
import type { ChatAttachment } from '../../types';
import type { CardOps } from './cards';
import type { SendQuestion } from './confirm';
import { markPluginText } from './promptMarks';
import { pluginStorage, type KeyValueStore } from './storage';
import type { WindowOps } from './windows';

export interface PromptAttach {
  text?: string;
  attachments?: ChatAttachment[];
  targetHerdrId?: string;
  focusPrompt?: boolean;
}

/** What only the page can do. */
export interface HostServices {
  notify(message: string, kind?: NotifyKind): void;
  storage: KeyValueStore;
  /** A recent click or key press, where the browser reports it. */
  userActive(): boolean;
  /** Shows the address and opens it only if the user agrees. */
  confirmLink(request: { pluginName: string; pluginId: string; url: string; valid(): boolean }): Promise<boolean>;
  saveFile(name: string, data: Blob): void;
  attachToPrompt?(input: PromptAttach): void;
  uploadAttachment(session: SessionRef, name: string, mimeType: string, data: Blob): Promise<ChatAttachment>;
  deleteAttachment(session: SessionRef, id: string): Promise<void>;
  /** Shows the whole message and its target; true only if the user agrees. */
  confirmSend(question: SendQuestion): Promise<boolean>;
  sendToAgent?(herdrId: string, input: {
    message: string; attachments?: ChatAttachment[]; skillSlug?: string;
  }): Promise<void>;
}

export interface HandlerEnv {
  pluginId: string;
  pluginName: string;
  services(): HostServices;
  isOpen(): boolean;
  /** Agents of the frame's session. */
  agents(): AgentTarget[];
  /** Skills switched on in the session's domain. */
  skills(): SkillRecord[];
  /** An attachment this plugin uploaded or was given. No other id is accepted. */
  attachment(session: SessionRef, id: string): ChatAttachment | undefined;
  /** The plugin made that attachment itself. */
  created(session: SessionRef, id: string): boolean;
  /** Records an upload of the plugin. */
  grant(session: SessionRef, record: ChatAttachment): void;
  /** Takes from the plugin's upload budget; the result gives it back. Throws when it is spent. */
  reserveUpload(bytes: number): () => void;
  /** The frame is where the user is, or is running what they asked for. */
  mayActForUser(): boolean;
  /** The plugin deleted this one. */
  forget(session: SessionRef, id: string): void;
  setViewState(state: Json): void;
  /** For the window this frame draws. */
  setCloseGuard(enabled: boolean): void;
  cards: CardOps;
  windows: WindowOps;
  storageChanged(domain: DomainName, keys: string[]): void;
  deliver(data: Payload, to: MessageTarget | undefined, session: SessionRef | null): number;
}

/**
 * Characters a person cannot see in a text but an agent still reads. Single joiners and variation
 * selectors stay: emoji and some scripts need them.
 */
const HIDDEN_TEXT = /(?![\n\t\u200c\u200d\p{Variation_Selector}])[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|\p{Variation_Selector}{2}|[\u200c\u200d\p{Variation_Selector}]{3}/u;

/** The text as it will be shown and sent. */
function visibleText(value: string): string {
  const text = value.replace(/\r\n?/g, '\n');
  if (HIDDEN_TEXT.test(text)) throw new HubError('bad_request', 'The text contains invisible characters');
  return text;
}

const info = ({ id, name, mimeType, size, isImage }: ChatAttachment): AttachmentInfo =>
  ({ id, name, mimeType, size, isImage });

export function createHostHandlers(env: HandlerEnv): HostHandlers {
  const storage = (session: SessionRef) => pluginStorage(env.pluginId, session.domain, env.services().storage);
  // The browser's activation covers the whole page, so the frame that asks must also be the user's.
  const gesture = async () => {
    const allowed = () => env.services().userActive() && env.mayActForUser();
    // A frame in its own process can ask before the page learns of the click in it.
    if (!allowed()) await new Promise(resolve => setTimeout(resolve, 250));
    if (!env.isOpen() || !allowed()) throw new HubError('gesture', 'This needs a click in the plugin');
  };
  const granted = (session: SessionRef, id: string) => {
    const record = env.attachment(session, id);
    if (!record) throw new HubError('not_found', 'Unknown attachment');
    return record;
  };
  const agent = (herdrId: string) => {
    const found = env.agents().find(candidate => candidate.herdrId === herdrId);
    if (!found) throw new HubError('not_found', 'Unknown agent in this session');
    return found;
  };
  /** An agent that can take a message now. */
  const listening = (herdrId: string) => {
    const found = agent(herdrId);
    if (found.blocked) throw new HubError('unavailable', 'The agent is waiting for your answer');
    return found;
  };

  return {
    // Named, so that a plugin cannot pass for 9hub.
    'notify': ({ message, kind }) => {
      env.services().notify(env.pluginName + ': ' + message, kind);
      return {};
    },

    'storage.get': ({ key }, { session }) => ({ value: storage(session!).get(key) }),
    'storage.set': ({ key, value }, { session }) => {
      const store = storage(session!);
      assertStorageQuota(store.entries(), key, value);
      try { store.set(key, value); } catch { throw new HubError('too_large', 'Browser storage is full'); }
      env.storageChanged(session!.domain, [key]);
      return {};
    },
    'storage.delete': ({ key }, { session }) => {
      storage(session!).delete(key);
      env.storageChanged(session!.domain, [key]);
      return {};
    },
    'storage.keys': (_, { session }) => ({ keys: storage(session!).keys() }),

    'viewState.set': ({ state }) => {
      env.setViewState(state);
      return {};
    },

    'card.publish': async ({ card }, { session, assertSession }) => {
      await env.cards.publish(session!, card, assertSession);
      return {};
    },
    'card.update': async ({ id, patch }, { session, assertSession }) => {
      await env.cards.update(session!, id, patch, assertSession);
      return {};
    },
    'card.remove': async ({ id }, { session }) => {
      await env.cards.remove(session!, id);
      return {};
    },
    'card.clear': async (_, { session }) => {
      await env.cards.clear(session!);
      return {};
    },

    'prompt.attach': ({ text, attachmentIds, targetHerdrId, focusPrompt }, { session }) => {
      if (targetHerdrId !== undefined) agent(targetHerdrId);
      const attachments = attachmentIds?.map(id => granted(session!, id));
      const attach = env.services().attachToPrompt;
      if (!attach) throw new HubError('unavailable', 'There is no prompt to add to');
      const shown = text === undefined ? undefined : visibleText(text);
      attach({ text: shown, attachments, targetHerdrId, focusPrompt });
      // So that the user knows that not all of the prompt is their own.
      if (shown) markPluginText(env.pluginName, shown);
      if (shown || attachments?.length) env.services().notify(
        env.pluginName + ' added ' + (shown ? 'text' : 'an attachment') + ' to your prompt. Check it before sending.');
      return {};
    },

    'file.save': async ({ name, data }) => {
      await gesture();
      env.services().saveFile(name, data);
      return { saved: true };
    },
    'link.open': async ({ url }, { session, assertSession }) => {
      await gesture();
      const opened = await env.services().confirmLink({
        pluginName: env.pluginName,
        pluginId: env.pluginId,
        // Normalised, so that a look-alike host name shows in its encoded form.
        url: new URL(url).href,
        valid: () => {
          if (!env.isOpen()) return false;
          try { if (session) assertSession(); } catch { return false; }
          return true;
        },
      });
      assertSession();
      return { opened };
    },

    'message.send': ({ data, to }, { session }) => ({ delivered: env.deliver(data, to, session) }),

    'attachments.upload': async ({ name, mimeType, data }, { session }) => {
      const refund = env.reserveUpload(data.size);
      let record: ChatAttachment;
      try {
        record = await env.services().uploadAttachment(session!, name, mimeType, data);
      } catch (error) {
        refund();
        throw error;
      }
      env.grant(session!, record);
      return { attachment: info(record) };
    },
    'attachments.delete': async ({ id }, { session }) => {
      granted(session!, id);
      await env.services().deleteAttachment(session!, id);
      env.forget(session!, id);
      return {};
    },

    'agents.send': async ({ herdrId, message, attachmentIds, skillSlug }, { session, assertSession }) => {
      const text = visibleText(message);
      const target = listening(herdrId);
      const skill = skillSlug === undefined ? undefined : env.skills().find(entry => entry.slug === skillSlug);
      if (skillSlug !== undefined && !skill) throw new HubError('not_found', 'Skill unavailable');
      const attachments = attachmentIds?.map(id => granted(session!, id)) ?? [];
      if (!env.services().sendToAgent) throw new HubError('unavailable', 'Messages cannot be sent here');
      const agreed = await env.services().confirmSend({
        pluginName: env.pluginName,
        pluginId: env.pluginId,
        agentName: target.name,
        agentRole: target.role,
        message: text,
        skillName: skill?.name,
        attachments: attachments.map(record => ({
          id: record.id, name: record.name, size: record.size, url: record.url,
          madeByPlugin: env.created(session!, record.id),
        })),
        valid: () => {
          if (!env.isOpen()) return false;
          try { assertSession(); } catch { return false; }
          return true;
        },
      });
      assertSession();
      if (!agreed) return { sent: false };
      // The user may have taken a while.
      listening(herdrId);
      const send = env.services().sendToAgent;
      if (!send) throw new HubError('unavailable', 'Messages cannot be sent here');
      await send(herdrId, { message: text, attachments, skillSlug });
      return { sent: true };
    },

    'window.open': ({ window }, { session }) => {
      env.windows.open(session!, window);
      return {};
    },
    'window.update': ({ id, patch }, { session }) => {
      env.windows.update(session!, id, patch);
      return {};
    },
    'window.focus': ({ id }, { session }) => {
      env.windows.focus(session!, id);
      return {};
    },
    'window.minimize': ({ id }, { session }) => {
      env.windows.minimize(session!, id);
      return {};
    },
    'window.close': ({ id }, { session }) => {
      env.windows.close(session!, id);
      return {};
    },
    'window.setCloseGuard': ({ enabled }) => {
      env.setCloseGuard(enabled);
      return {};
    },
  };
}
