import { wrapHost, type AgentMessage, type AgentTarget, type Capability, type ChatAttachment,
  type DomainName, type PluginHost, type SkillRecord } from './index.js';

type Session = ReturnType<PluginHost['session']>;
export interface FakeHostOptions {
  session?: Session;
  domain?: DomainName;
  pluginId?: string;
  agents?: AgentTarget[];
  skills?: SkillRecord[];
  theme?: PluginHost['theme'];
  storage?: Map<string, unknown>;
  sendError?: Error;
  enforceCapabilities?: boolean;
  capabilities?: readonly Capability[];
}

export interface FakeHost extends PluginHost {
  uploads: Array<{ file: File; attachment: ChatAttachment; session: NonNullable<Session> }>;
  sends: Array<AgentMessage & { herdrId: string }>;
  deletes: string[];
  notifications: Array<Parameters<PluginHost['notify']>>;
  dialog: Parameters<PluginHost['openDialog']>[0] | null;
  sendError?: Error;
  switchSession(session: Session): void;
}

export function createFakeHost(options: FakeHostOptions = {}): FakeHost {
  const initial = options.session === undefined
    ? { id: 'fake', domain: options.domain ?? 'PERSONAL' }
    : options.session && { ...options.session };
  let current = initial;
  const preferences = options.storage ?? new Map();
  function lockedSession() {
    if (!initial || current?.id !== initial.id || current.domain !== initial.domain)
      throw new Error('Session changed or unavailable');
    return initial;
  }
  function key(name: string) {
    return `niu:plugin:${options.pluginId ?? 'fake'}:${lockedSession().domain}:${name}`;
  }
  const host: PluginHost = {
    session: () => current && { ...current },
    agents() { lockedSession(); return options.agents ?? []; },
    skills() { lockedSession(); return options.skills ?? []; },
    async sendToAgent(herdrId, input) {
      const target = host.agents().find(agent => agent.herdrId === herdrId);
      if (!target) throw new Error('Unknown agent');
      if (target.blocked || target.status === 'blocked') throw new Error('Agent blocked');
      if (input.skillSlug && !host.skills().some(skill => skill.slug === input.skillSlug))
        throw new Error('Unknown skill');
      if (fake.sendError) throw fake.sendError;
      fake.sends.push(structuredClone({ ...input, herdrId }));
    },
    async uploadAttachment(file) {
      const session = { ...lockedSession() };
      const id = 'upload-' + (fake.uploads.length + 1);
      const attachment = {
        id, name: file.name, mimeType: file.type, size: file.size,
        path: '/fake/' + id, url: '/fake/' + id, isImage: file.type.startsWith('image/'),
      };
      fake.uploads.push({ session, file, attachment });
      return attachment;
    },
    async deleteAttachment(id) { lockedSession(); fake.deletes.push(id); },
    notify(...args) { fake.notifications.push(args); },
    openDialog(render) { fake.dialog = render; },
    closeDialog() { fake.dialog = null; },
    storage: {
      get: name => structuredClone(preferences.get(key(name))),
      set(name, value) { preferences.set(key(name), structuredClone(value)); },
    },
    theme: options.theme ?? {
      fontSize: 14, viewScale: 1,
      tokens: {
        bgMain: '#282c34', bgChrome: '#21252b', bgElevated: '#2c313a', border: '#3b4048',
        textPrimary: '#abb2bf', textSecondary: '#868d9a', textMuted: '#636b78',
        blue: '#61afef', yellow: '#e5c07b', red: '#e06c75',
      },
    },
  };
  const fake: FakeHost = {
    ...(options.enforceCapabilities ? wrapHost(host, options.capabilities ?? []) : host),
    uploads: [], sends: [], deletes: [], notifications: [], dialog: null,
    sendError: options.sendError,
    switchSession(session) { current = session && { ...session }; },
  };
  return fake;
}
