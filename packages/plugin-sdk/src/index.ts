import type { ComponentType, ReactNode } from 'react';

export const API_VERSION = 1;
const domains = ['PERSONAL', 'WORK', 'EXTRAS'] as const;
const capabilities = ['agents:send', 'attachments', 'skills:read', 'storage', 'panels:alert'] as const;
export type DomainName = typeof domains[number];
export type Capability = typeof capabilities[number];

export interface AgentTarget {
  herdrId: string;
  name: string;
  role: string;
  provider: string;
  model: string;
  status: string;
  live: boolean;
  blocked: boolean;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  path: string;
  url: string;
  isImage: boolean;
}

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
}

export interface ThemeTokens {
  bgMain: string;
  bgChrome: string;
  bgElevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  blue: string;
  yellow: string;
  red: string;
}

export interface AgentMessage {
  message: string;
  attachments: ChatAttachment[];
  skillSlug?: string;
}

export interface PluginHost {
  session(): { id: string; domain: DomainName } | null;
  agents(): AgentTarget[];
  sendToAgent(herdrId: string, input: AgentMessage): Promise<void>;
  uploadAttachment(file: File): Promise<ChatAttachment>;
  deleteAttachment(id: string): Promise<void>;
  skills(): SkillRecord[];
  notify(message: string, kind?: 'info' | 'success' | 'warning' | 'error'): void;
  openDialog(render: () => ReactNode): void;
  closeDialog(): void;
  storage: { get(key: string): unknown; set(key: string, value: unknown): void };
  theme: { tokens: ThemeTokens; fontSize: number; viewScale: number };
}

export interface PluginContext { host: PluginHost }
export type PluginImage = { name: string; attachmentId?: string } & (
  | { file: File; blob?: Blob; url?: string }
  | { file?: File; blob: Blob; url?: string }
  | { file?: File; blob?: Blob; url: string }
);
export interface ImageActionContext extends PluginContext { image: PluginImage }

export interface PluginCommand {
  id: string;
  slash?: string;
  aliases?: readonly string[];
  title: string;
  shortcut?: string;
  run(ctx: PluginContext): void | Promise<void>;
}

export interface ImageAction {
  id: string;
  label: string;
  run(ctx: ImageActionContext): void | Promise<void>;
}

export type PluginPanel = { id: string; title: string } & (
  | { type: 'iframe'; url: string; render?: never }
  | { type: 'component'; render(ctx: PluginContext): ReactNode; url?: never }
);

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  domains: readonly DomainName[];
  capabilities: readonly Capability[];
  commands?: readonly PluginCommand[];
  imageActions?: readonly ImageAction[];
  panels?: readonly PluginPanel[];
  settings?: () => Promise<{ default: ComponentType<PluginContext> }>;
}

export type PluginDefinition = PluginManifest & { apiVersion: typeof API_VERSION };

export function definePlugin<T extends PluginDefinition>(def: T): T {
  return def;
}

export function isCompatible(manifest: Pick<PluginManifest, 'apiVersion'>): boolean {
  return manifest.apiVersion === API_VERSION;
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+([\w.-]+))?$/;

function validVersion(version: string) {
  const match = semver.exec(version);
  if (!match) return false;
  const [, , , , pre, build] = match;
  return [pre, build].every(part => !part || part.split('.').every(id => /^[A-Za-z0-9-]+$/.test(id)))
    && !pre?.split('.').some(id => /^0\d+$/.test(id));
}

export function validateManifest(manifest: unknown): string[] {
  if (!manifest || typeof manifest !== 'object') return ['Expected a manifest object'];
  const m = manifest as PluginManifest;
  const errors: string[] = [];
  if (typeof m.id !== 'string' || !slug.test(m.id)) errors.push('Invalid plugin id');
  if (typeof m.name !== 'string' || !m.name.trim()) errors.push('Missing plugin name');
  if (typeof m.version !== 'string' || !validVersion(m.version)) errors.push('Expected a semantic version');
  if (!isCompatible(m)) errors.push('Unsupported apiVersion');
  if (!Array.isArray(m.domains) || !m.domains.length || m.domains.some(d => !domains.includes(d)))
    errors.push('Invalid domains');
  if (!Array.isArray(m.capabilities) || m.capabilities.some(c => !capabilities.includes(c)))
    errors.push('Invalid capabilities');

  const seen = new Set<string>();
  function claim(kind: string, value: unknown) {
    if (typeof value !== 'string' || !value.trim()) {
      errors.push('Invalid ' + kind);
      return;
    }
    const key = kind + ' ' + value.trim().toLowerCase();
    if (seen.has(key)) errors.push('Duplicate ' + key);
    seen.add(key);
  }

  if (m.commands !== undefined && !Array.isArray(m.commands)) return [...errors, 'Invalid commands'];
  for (const cmd of m.commands ?? []) {
    claim('command id', cmd?.id);
    if (cmd?.shortcut !== undefined) {
      const shortcut = typeof cmd.shortcut === 'string'
        ? cmd.shortcut.toLowerCase().split('+').map((s: string) => s.trim()).sort().join('+')
        : cmd.shortcut;
      claim('shortcut', shortcut);
    }
    if (cmd?.slash !== undefined) claim('slash', cmd.slash);
    if (cmd?.aliases !== undefined) {
      if (!Array.isArray(cmd.aliases)) errors.push('Invalid aliases');
      else for (const alias of cmd.aliases) claim('slash', alias);
    }
  }
  return errors;
}

// Capability checks catch mistakes in reviewed code. They provide no sandbox.
export function wrapHost(host: PluginHost, declared: readonly Capability[]): PluginHost {
  const allowed = new Set(declared);
  function check(capability: Capability) {
    if (!allowed.has(capability)) throw new Error('Undeclared capability: ' + capability);
  }
  return {
    session: () => host.session(),
    agents() { check('agents:send'); return host.agents(); },
    async sendToAgent(id, input) { check('agents:send'); return host.sendToAgent(id, input); },
    async uploadAttachment(file) { check('attachments'); return host.uploadAttachment(file); },
    async deleteAttachment(id) { check('attachments'); return host.deleteAttachment(id); },
    skills() { check('skills:read'); return host.skills(); },
    notify: (...args) => host.notify(...args),
    openDialog: render => host.openDialog(render),
    closeDialog: () => host.closeDialog(),
    storage: {
      get(key) { check('storage'); return host.storage.get(key); },
      set(key, value) { check('storage'); host.storage.set(key, value); },
    },
    get theme() { return host.theme; },
  };
}
