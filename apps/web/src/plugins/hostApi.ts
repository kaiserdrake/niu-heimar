import { wrapHost, type AgentMessage, type DomainName, type PluginHost, type PluginManifest } from '@9hub/plugin-sdk';
import type { AgentNode, ChatAttachment, SkillRecord } from '../types';
import { hubFetch, readFileAsBase64 } from '../api';

export interface HostState {
  session: ReturnType<PluginHost['session']>;
  agents: AgentNode[];
  skills: SkillRecord[];
  theme: PluginHost['theme'];
  notify: PluginHost['notify'];
  send(id: string, input: AgentMessage): Promise<void>;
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

export function createHost(manifest: PluginManifest, current: () => HostState,
  dialog: Pick<PluginHost, 'openDialog' | 'closeDialog'>, preferred?: string,
  storage = localStorage): PluginHost {
  const owner = current().session;
  if (!owner) throw new Error('No active session.');
  function session() {
    const now = current().session;
    return owner && now?.id === owner.id && now.domain === owner.domain ? { ...owner } : null;
  }
  function requireSession() {
    const value = session();
    if (!value) throw new Error('Active session changed.');
    return value.id;
  }
  function agents() {
    const scope = session();
    if (!scope) return [];
    return current().agents.filter(a => a.session_id === scope.id && a.role !== 'orchestrator-parked')
      .map(a => ({ herdrId: a.herdr_id, name: a.name, role: a.role, provider: a.provider,
        model: a.model, status: a.status, live: a.hc_state === 'live', blocked: a.status === 'blocked' }))
      .sort((a, b) => Number(b.herdrId === preferred) - Number(a.herdrId === preferred));
  }
  function skills() {
    const scope = session();
    if (!scope) return [];
    return current().skills.filter(sk => {
      if (sk.enabled !== 1) return false;
      try {
        const domains = JSON.parse(sk.domains_json);
        return Array.isArray(domains) && domains.includes(scope.domain);
      } catch { return false; }
    }).map(({ id, name, slug }) => ({ id, name, slug }));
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
    get theme() { return current().theme; },
  }, manifest.capabilities);
}
