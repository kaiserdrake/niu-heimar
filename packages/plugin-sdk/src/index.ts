import type { ComponentType, ReactNode } from 'react';

export const API_VERSION = 1;
const domains = ['PERSONAL', 'WORK', 'EXTRAS'] as const;
const capabilities = [
  'agents:send',
  'attachments',
  'skills:read',
  'storage',
  'ade:cards',
  'windows',
  'prompt:attach',
] as const;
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
  bgPty?: string;
  border: string;
  borderSubtle?: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  blue: string;
  cyan?: string;
  green?: string;
  purple?: string;
  yellow: string;
  red: string;
  isLight?: boolean;
}

export type AdeCardStatus = 'idle' | 'working' | 'ready' | 'done' | 'warning' | 'error';
export type AdeCardPlacement = 'inline' | 'bottom' | 'sticky';
export type AdeCardAccent = 'blue' | 'cyan' | 'green' | 'yellow' | 'red' | 'purple';

/** Curated icon keys mapped by host to lucide-react icons so cards stay crisp and theme-safe. */
export type AdeCardIcon =
  | 'sparkles'
  | 'image'
  | 'pencil'
  | 'terminal'
  | 'file'
  | 'check'
  | 'alert'
  | 'puzzle'
  | 'layers';

export interface AdeCardAction {
  id: string;
  label: string;
  icon?: 'open' | 'focus' | 'send' | 'copy' | 'download' | 'refresh' | 'close';
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  onClick(): void | Promise<void>;
}

export interface AdeCardImage {
  /** Allowed: blob:, data:image/* (<= 2 MB), upload:att-*, or same-origin /api/uploads/*, /api/attachments/*, /api/sessions/<id>/trace-image */
  src: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface AdeCardMetaItem {
  label: string;
  value: string;
}

export interface AdeCardBody {
  /** Structured markdown body (rendered with 9hub MarkdownText; searchable). */
  bodyMarkdown?: string;
  /** Safe image thumbnails rendered in a responsive strip inside the card body. */
  images?: readonly AdeCardImage[];
  /** Compact key-value metadata pills/rows inside the body. */
  meta?: readonly AdeCardMetaItem[];
  /** Optional custom React body for reviewed in-process plugins (wrapped in PluginBoundary). */
  renderBody?: () => ReactNode;
}

export interface AdeCardInput extends AdeCardBody {
  /** Stable id within (pluginId, sessionId). Re-publishing with the same id updates in place. */
  id: string;
  title: string;
  /** Compact monospace chip next to title (e.g. "3 marks", "draft", "v2"). */
  badge?: string;
  /** Secondary monospace descriptor (e.g. "screenshot.png · 1440×900"). */
  subtitle?: string;
  icon?: AdeCardIcon;
  accent?: AdeCardAccent;
  status?: AdeCardStatus;
  /** Explicit pill label; defaults to status name ("working", "ready", "done", etc.). */
  statusLabel?: string;
  /** Default: 'bottom' (snapped to bottom of stream). */
  placement?: AdeCardPlacement;
  /** Allows user to toggle between 'bottom' (stream-snapped) and 'sticky' (viewport-pinned). Default: true for non-inline cards. */
  pinnable?: boolean;
  /** Default: true when card has body content. */
  collapsible?: boolean;
  /** Default: false (compact single-row card until expanded). */
  defaultExpanded?: boolean;
  /** Default: true (allows user to dismiss card from ADE). */
  dismissible?: boolean;
  /** Target agent stream herdrId; defaults to the session's Lead ADE stream. */
  targetHerdrId?: string;
  /** Right-aligned header action buttons (max 3 recommended). */
  actions?: readonly AdeCardAction[];
  /** Fired if the user dismisses the card via its close button. */
  onDismiss?: () => void;
}

export type AdeCardPatch = Partial<Omit<AdeCardInput, 'id'>>;

export interface AdeCardHandle {
  readonly id: string;
  update(patch: AdeCardPatch): void;
  remove(): void;
}

export interface PluginWindowHeaderPatch {
  title?: string;
  subtitle?: string;
  icon?: AdeCardIcon;
  badge?: string;
  badgeTone?: 'muted' | 'blue' | 'yellow' | 'green' | 'red';
}

export interface PluginWindowControls {
  minimize(): void;
  restore(): void;
  focus(): void;
  close(): void;
  setHeader(patch: PluginWindowHeaderPatch): void;
}

export interface PluginWindowOptions extends PluginWindowHeaderPatch {
  /** Stable id within plugin, e.g. "editor". Re-opening focuses & restores the existing window. */
  id: string;
  title: string;
  defaultSize?: { width: number; height: number };
  minSize?: { width: number; height: number };
  minimized?: boolean;
  /** Return false to cancel close (e.g. show unsaved confirmation inside window). */
  onBeforeClose?: () => boolean | Promise<boolean>;
  /** Notifies plugin when window minimized/focused/open state changes (e.g. to sync ADE card badge/actions). */
  onStateChange?: (state: { open: boolean; minimized: boolean; focused: boolean }) => void;
  render: (controls: PluginWindowControls) => ReactNode;
}

export interface PluginWindowHandle extends PluginWindowControls {
  readonly id: string;
}

export type FloatingWindowPatch = PluginWindowHeaderPatch;
export type FloatingWindowInput = PluginWindowOptions;
export type FloatingWindowHandle = PluginWindowHandle;

export interface PromptAttachmentInput {
  text?: string;
  attachments?: readonly ChatAttachment[];
  /** Target herdrId; defaults to Lead agent. */
  targetHerdrId?: string;
  focusPrompt?: boolean;
}

export type PromptAttachInput = PromptAttachmentInput;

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
  theme: { tokens: ThemeTokens; fontSize: number; viewScale: number; fontFamily?: string };
  publishCard(card: AdeCardInput): AdeCardHandle;
  updateCard(id: string, patch: AdeCardPatch): void;
  removeCard(id: string): void;
  clearCards(): void;
  openWindow(options: PluginWindowOptions): PluginWindowHandle;
  focusWindow(id: string): void;
  minimizeWindow(id: string): void;
  closeWindow(id: string): void;
  attachToPrompt?(input: PromptAttachmentInput): void;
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

export type PluginPanel = {
  id: string;
  title: string;
  type: 'component';
  render(ctx: PluginContext): ReactNode;
  url?: never;
};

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

  if (m.panels !== undefined && (!Array.isArray(m.panels) ||
      m.panels.some(panel => panel?.type !== 'component' || typeof panel.render !== 'function' || panel.url !== undefined)))
    errors.push('Invalid panels');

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
    publishCard(card) { check('ade:cards'); return host.publishCard(card); },
    updateCard(id, patch) { check('ade:cards'); host.updateCard(id, patch); },
    removeCard(id) { check('ade:cards'); host.removeCard(id); },
    clearCards() { check('ade:cards'); host.clearCards(); },
    openWindow(options) { check('windows'); return host.openWindow(options); },
    focusWindow(id) { check('windows'); host.focusWindow(id); },
    minimizeWindow(id) { check('windows'); host.minimizeWindow(id); },
    closeWindow(id) { check('windows'); host.closeWindow(id); },
    attachToPrompt(input) { check('prompt:attach'); host.attachToPrompt?.(input); },
  };
}
