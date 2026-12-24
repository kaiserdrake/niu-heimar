import {
  wrapHost,
  type AdeCardHandle,
  type AdeCardInput,
  type AdeCardPatch,
  type AgentMessage,
  type DomainName,
  type PluginHost,
  type PluginManifest,
  type PluginWindowHandle,
  type PluginWindowHeaderPatch,
  type PluginWindowOptions,
  type PromptAttachmentInput,
} from '@9hub/plugin-sdk';
import type { AgentNode, ChatAttachment, SkillRecord } from '../types';
import { hubFetch, readFileAsBase64 } from '../api';
import {
  clearPluginCards,
  publishPluginCard,
  removePluginCard,
  updatePluginCard,
} from './pluginCards';
import {
  closePluginWindow,
  focusPluginWindow,
  minimizePluginWindow,
  openPluginWindow,
  restorePluginWindow,
  updatePluginWindow,
} from './pluginWindows';

export interface HostState {
  session: ReturnType<PluginHost['session']>;
  agents: AgentNode[];
  skills: SkillRecord[];
  theme: PluginHost['theme'];
  notify: PluginHost['notify'];
  send(id: string, input: AgentMessage): Promise<void>;
  attachToPrompt?: (input: PromptAttachmentInput) => void;
}

export function preferences(id: string, domain: DomainName, storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const prefix = 'niu:plugin:' + id + ':' + domain + ':';
  return {
    get(key: string) {
      const raw = storage.getItem(prefix + key);
      if (raw !== null) try { return JSON.parse(raw); } catch { return undefined; }
    },
    set(key: string, value: unknown) { storage.setItem(prefix + key, JSON.stringify(value)); },
  };
}

type Scope = NonNullable<HostState['session']>;

/** The agents of one session, the preferred one first. Shared by both plugin APIs. */
export function sessionAgents(agents: readonly AgentNode[], scope: Scope, preferred?: string) {
  return agents.filter(a => a.session_id === scope.id && a.role !== 'orchestrator-parked')
    .map(a => ({ herdrId: a.herdr_id, name: a.name, role: a.role, provider: a.provider,
      model: a.model, status: a.status, live: a.hc_state === 'live', blocked: a.status === 'blocked' }))
    .sort((a, b) => Number(b.herdrId === preferred) - Number(a.herdrId === preferred));
}

/** The skills switched on in the session's domain. */
export function domainSkills(skills: readonly SkillRecord[], scope: Scope) {
  return skills.filter(sk => {
    if (sk.enabled !== 1) return false;
    try {
      const domains = JSON.parse(sk.domains_json);
      return Array.isArray(domains) && domains.includes(scope.domain);
    } catch { return false; }
  }).map(({ id, name, slug }) => ({ id, name, slug }));
}

/** Only the colours and sizes a plugin may see. */
export function pluginTheme(theme: HostState['theme']): HostState['theme'] {
  const t = theme.tokens;
  return {
    fontSize: theme.fontSize,
    viewScale: theme.viewScale,
    fontFamily: theme.fontFamily,
    tokens: {
      bgMain: t.bgMain,
      bgChrome: t.bgChrome,
      bgElevated: t.bgElevated,
      bgPty: t.bgPty,
      border: t.border,
      borderSubtle: t.borderSubtle,
      textPrimary: t.textPrimary,
      textSecondary: t.textSecondary,
      textMuted: t.textMuted,
      blue: t.blue,
      cyan: t.cyan,
      green: t.green,
      purple: t.purple,
      yellow: t.yellow,
      red: t.red,
      isLight: t.isLight,
    },
  };
}

export function createHost(manifest: PluginManifest, current: () => HostState,
  dialog: Pick<PluginHost, 'openDialog' | 'closeDialog'>, preferred?: string,
  storage = localStorage): PluginHost {
  const owner = current().session;
  if (!owner) throw new Error('No active session.');
  function session() {
    const now = current().session;
    return owner && now?.id === owner.id && now.domain === owner.domain ? { ...owner } : null;
  }
  function requireSessionScope() {
    const value = session();
    if (!value) throw new Error('Active session changed.');
    return value;
  }
  function requireSession() {
    return requireSessionScope().id;
  }
  function agents() {
    const scope = session();
    return scope ? sessionAgents(current().agents, scope, preferred) : [];
  }
  function skills() {
    const scope = session();
    return scope ? domainSkills(current().skills, scope) : [];
  }
  return wrapHost({
    ...dialog, session, agents, skills,
    async sendToAgent(id, input) {
      requireSession();
      const agent = agents().find(a => a.herdrId === id);
      if (!agent) throw new Error('Unknown agent in this session.');
      if (agent.blocked) throw new Error('Agent is waiting for your answer.');
      if (input.skillSlug !== undefined && (!manifest.capabilities.includes('skills:read') ||
          !skills().some(sk => sk.slug === input.skillSlug))) throw new Error('Skill unavailable.');
      await current().send(id, input);
    },
    async uploadAttachment(file) {
      const dataBase64 = await readFileAsBase64(file);
      const { attachments } = await hubFetch<{ attachments: ChatAttachment[] }>('/api/attachments', {
        method: 'POST', body: JSON.stringify({ sessionId: requireSession(),
          files: [{ name: file.name, mimeType: file.type, dataBase64 }] }),
      });
      if (!attachments?.[0]?.id) throw new Error('Upload failed.');
      return attachments[0];
    },
    async deleteAttachment(id) {
      await hubFetch('/api/attachments/' + encodeURIComponent(id), {
        method: 'DELETE', body: JSON.stringify({ sessionId: requireSession() }),
      });
    },
    notify: (...args) => current().notify(...args),
    storage: preferences(manifest.id, owner.domain, storage),
    get theme() { return pluginTheme(current().theme); },
    publishCard(card: AdeCardInput): AdeCardHandle {
      const scope = requireSessionScope();
      publishPluginCard({ pluginId: manifest.id, sessionId: scope.id, domain: scope.domain }, card);
      return {
        id: card.id,
        update(patch: AdeCardPatch) {
          const currentScope = requireSessionScope();
          updatePluginCard({ pluginId: manifest.id, sessionId: currentScope.id }, card.id, patch);
        },
        remove() {
          const currentScope = requireSessionScope();
          removePluginCard({ pluginId: manifest.id, sessionId: currentScope.id }, card.id);
        },
      };
    },
    updateCard(id: string, patch: AdeCardPatch) {
      const scope = requireSessionScope();
      updatePluginCard({ pluginId: manifest.id, sessionId: scope.id }, id, patch);
    },
    removeCard(id: string) {
      const scope = requireSessionScope();
      removePluginCard({ pluginId: manifest.id, sessionId: scope.id }, id);
    },
    clearCards() {
      const scope = requireSessionScope();
      clearPluginCards(manifest.id, scope.id);
    },
    openWindow(options: PluginWindowOptions): PluginWindowHandle {
      const scope = requireSessionScope();
      openPluginWindow({ pluginId: manifest.id, sessionId: scope.id, domain: scope.domain }, options);
      return {
        id: options.id,
        minimize() {
          const currentScope = requireSessionScope();
          minimizePluginWindow({ pluginId: manifest.id, sessionId: currentScope.id }, options.id);
        },
        restore() {
          const currentScope = requireSessionScope();
          restorePluginWindow({ pluginId: manifest.id, sessionId: currentScope.id }, options.id);
        },
        focus() {
          const currentScope = requireSessionScope();
          focusPluginWindow({ pluginId: manifest.id, sessionId: currentScope.id }, options.id);
        },
        close() {
          const currentScope = requireSessionScope();
          closePluginWindow({ pluginId: manifest.id, sessionId: currentScope.id }, options.id);
        },
        setHeader(patch: PluginWindowHeaderPatch) {
          const currentScope = requireSessionScope();
          updatePluginWindow({ pluginId: manifest.id, sessionId: currentScope.id }, options.id, patch);
        },
      };
    },
    focusWindow(id: string) {
      const scope = requireSessionScope();
      focusPluginWindow({ pluginId: manifest.id, sessionId: scope.id }, id);
    },
    minimizeWindow(id: string) {
      const scope = requireSessionScope();
      minimizePluginWindow({ pluginId: manifest.id, sessionId: scope.id }, id);
    },
    closeWindow(id: string) {
      const scope = requireSessionScope();
      closePluginWindow({ pluginId: manifest.id, sessionId: scope.id }, id);
    },
    attachToPrompt(input: PromptAttachmentInput) {
      requireSessionScope();
      current().attachToPrompt?.(input);
    },
  }, manifest.capabilities);
}
