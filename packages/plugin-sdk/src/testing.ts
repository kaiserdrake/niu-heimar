import {
  wrapHost,
  type AdeCardHandle,
  type AdeCardInput,
  type AdeCardPatch,
  type AgentMessage,
  type AgentTarget,
  type Capability,
  type ChatAttachment,
  type DomainName,
  type PluginHost,
  type PluginWindowHandle,
  type PluginWindowHeaderPatch,
  type PluginWindowOptions,
  type PromptAttachmentInput,
  type SkillRecord,
} from './index.js';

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

export interface FakeWindowRecord {
  options: PluginWindowOptions;
  minimized: boolean;
  focused: boolean;
}

export interface FakeHost extends PluginHost {
  uploads: Array<{ file: File; attachment: ChatAttachment; session: NonNullable<Session> }>;
  sends: Array<AgentMessage & { herdrId: string }>;
  deletes: string[];
  notifications: Array<Parameters<PluginHost['notify']>>;
  dialog: Parameters<PluginHost['openDialog']>[0] | null;
  cards: Map<string, AdeCardInput>;
  windows: Map<string, FakeWindowRecord>;
  promptAttachments: PromptAttachmentInput[];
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
      fontSize: 14,
      viewScale: 1,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      tokens: {
        bgMain: '#282c34', bgChrome: '#21252b', bgElevated: '#2c313a', bgPty: '#1e222a',
        border: '#3b4048', borderSubtle: '#2f343d',
        textPrimary: '#abb2bf', textSecondary: '#868d9a', textMuted: '#636b78',
        blue: '#61afef', cyan: '#56b6c2', green: '#98c379', purple: '#c678dd',
        yellow: '#e5c07b', red: '#e06c75', isLight: false,
      },
    },
    publishCard(card): AdeCardHandle {
      lockedSession();
      fake.cards.set(card.id, { ...card });
      return {
        id: card.id,
        update(patch: AdeCardPatch) { host.updateCard(card.id, patch); },
        remove() { host.removeCard(card.id); },
      };
    },
    updateCard(id, patch) {
      lockedSession();
      const existing = fake.cards.get(id);
      if (!existing) return;
      fake.cards.set(id, { ...existing, ...patch, id });
    },
    removeCard(id) {
      lockedSession();
      fake.cards.delete(id);
    },
    clearCards() {
      lockedSession();
      fake.cards.clear();
    },
    openWindow(winOptions): PluginWindowHandle {
      lockedSession();
      const minimized = Boolean(winOptions.minimized);
      const focused = !minimized;
      const record: FakeWindowRecord = { options: { ...winOptions }, minimized, focused };
      fake.windows.set(winOptions.id, record);
      winOptions.onStateChange?.({ open: true, minimized, focused });
      return {
        id: winOptions.id,
        minimize() { host.minimizeWindow(winOptions.id); },
        restore() { host.focusWindow(winOptions.id); },
        focus() { host.focusWindow(winOptions.id); },
        close() { host.closeWindow(winOptions.id); },
        setHeader(patch: PluginWindowHeaderPatch) {
          lockedSession();
          const currentWin = fake.windows.get(winOptions.id);
          if (!currentWin) return;
          currentWin.options = { ...currentWin.options, ...patch, id: winOptions.id };
        },
      };
    },
    focusWindow(id) {
      lockedSession();
      const currentWin = fake.windows.get(id);
      if (!currentWin) return;
      currentWin.minimized = false;
      currentWin.focused = true;
      currentWin.options.onStateChange?.({ open: true, minimized: false, focused: true });
    },
    minimizeWindow(id) {
      lockedSession();
      const currentWin = fake.windows.get(id);
      if (!currentWin) return;
      currentWin.minimized = true;
      currentWin.focused = false;
      currentWin.options.onStateChange?.({ open: true, minimized: true, focused: false });
    },
    closeWindow(id) {
      lockedSession();
      const currentWin = fake.windows.get(id);
      if (!currentWin) return;
      fake.windows.delete(id);
      currentWin.options.onStateChange?.({ open: false, minimized: false, focused: false });
    },
    attachToPrompt(input) {
      lockedSession();
      fake.promptAttachments.push(structuredClone(input));
    },
  };
  const fake: FakeHost = {
    ...(options.enforceCapabilities ? wrapHost(host, options.capabilities ?? []) : host),
    uploads: [], sends: [], deletes: [], notifications: [], dialog: null,
    cards: new Map(), windows: new Map(), promptAttachments: [],
    sendError: options.sendError,
    switchSession(session) { current = session && { ...session }; },
  };
  return fake;
}
