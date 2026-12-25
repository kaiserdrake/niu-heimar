import type { ComponentType, ReactNode } from 'react';
import { commandErrors, MAX_COMMAND_TITLE, type CommandInvocation, type PluginCommandArgs } from './commands.js';
import {
  CAPABILITIES,
  DOMAINS,
  isDisplayText,
  isSemver,
  PLUGIN_ID,
  shortcutKey,
  type AdeCardAccent,
  type AdeCardIcon,
  type AdeCardPlacement,
  type AdeCardStatus,
  type AgentTarget,
  type Capability,
  type DomainName,
  type SkillRecord,
  type ThemeInfo,
} from './shared.js';

export * from './commands.js';
export { isDisplayText, shortcutKey } from './shared.js';
export type {
  AdeCardAccent,
  AdeCardIcon,
  AdeCardPlacement,
  AdeCardStatus,
  AgentTarget,
  Capability,
  DomainName,
  SkillRecord,
  ThemeInfo,
  ThemeTokens,
} from './shared.js';

export const API_VERSION = 1;

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  path: string;
  url: string;
  isImage: boolean;
}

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
  /** Remove the card once the `targetHerdrId` agent has worked and finished its turn. */
  dismissOnReply?: boolean;
  /** Close the card when the user sends a prompt to the agent it is shown under. Ignored while pinned. */
  dismissOnPrompt?: boolean;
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
  theme: ThemeInfo;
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
  /**
   * Opts the command into text after its label. `{}` is enough. Without it the command runs only
   * when the label is typed alone, and `/label some text` stays an ordinary prompt.
   */
  args?: PluginCommandArgs;
  run(ctx: PluginCommandContext): void | Promise<void>;
}

export interface PluginCommandContext extends PluginContext {
  /** Always set by hosts on SDK 1.2.0 or later. Absent on older hosts. */
  invocation?: CommandInvocation;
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

export function validateManifest(manifest: unknown): string[] {
  if (!manifest || typeof manifest !== 'object') return ['Expected a manifest object'];
  const m = manifest as PluginManifest;
  const errors: string[] = [];
  if (typeof m.id !== 'string' || !PLUGIN_ID.test(m.id)) errors.push('Invalid plugin id');
  if (typeof m.name !== 'string' || !m.name.trim()) errors.push('Missing plugin name');
  if (typeof m.version !== 'string' || !isSemver(m.version)) errors.push('Expected a semantic version');
  if (!isCompatible(m)) errors.push('Unsupported apiVersion');
  if (!Array.isArray(m.domains) || !m.domains.length || m.domains.some(d => !DOMAINS.includes(d)))
    errors.push('Invalid domains');
  if (!Array.isArray(m.capabilities) || m.capabilities.some(c => !CAPABILITIES.includes(c)))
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
      claim('shortcut', typeof cmd.shortcut === 'string' ? shortcutKey(cmd.shortcut) : cmd.shortcut);
    }
    if (cmd?.title !== undefined && !isDisplayText(cmd.title, MAX_COMMAND_TITLE))
      errors.push('Invalid command title');
    if (cmd?.aliases !== undefined && !Array.isArray(cmd.aliases)) errors.push('Invalid aliases');
  }
  return [...errors, ...commandErrors(m.commands ?? [])];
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
