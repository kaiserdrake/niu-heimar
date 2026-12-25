// Data that crosses between 9hub and an installed plugin.

import type { CommandInvocation, PluginCommandArgs } from '../commands.js';
import type {
  AdeCardAccent,
  AdeCardIcon,
  AdeCardPlacement,
  AdeCardStatus,
  AgentTarget,
  Capability,
  DomainName,
  SkillRecord,
  ThemeInfo,
} from '../shared.js';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };
/** Json that may also carry Blobs, e.g. an image handed from the background to a window. */
export type Payload = Json | Blob | Payload[] | { [key: string]: Payload | undefined };

// Manifest (manifest.json)

export type SurfaceType = 'card' | 'window' | 'panel' | 'settings';

export interface ManifestCommand {
  id: string;
  slash?: string;
  aliases?: string[];
  title: string;
  shortcut?: string;
  args?: PluginCommandArgs;
}

export interface ManifestImageAction {
  id: string;
  label: string;
}

export interface ManifestSurface {
  id: string;
  type: SurfaceType;
  /** Required for panels. */
  title?: string;
}

export interface PluginManifestV2 {
  id: string;
  name: string;
  version: string;
  apiVersion: 2;
  description?: string;
  /** HTML page inside the package, loaded by the background frame and every surface frame. */
  entry: string;
  domains: DomainName[];
  capabilities: Capability[];
  /** https origins the plugin may contact. Never granted in WORK. */
  network?: string[];
  commands?: ManifestCommand[];
  imageActions?: ManifestImageAction[];
  surfaces?: ManifestSurface[];
}

// Frames and context

export interface SessionRef {
  id: string;
  domain: DomainName;
}

export type FrameAddress =
  | { role: 'background' }
  | {
    role: 'surface';
    surface: { id: string; type: SurfaceType };
    /** Card id, window id, or the surface id for panels and settings. */
    instance: string;
  };

export interface FrameContext {
  session: SessionRef | null;
  /** Empty without `agents:send`. */
  agents: AgentTarget[];
  /** Empty without `skills:read`. */
  skills: SkillRecord[];
  theme: ThemeInfo;
  /** False in WORK: the frame cannot reach the manifest's network hosts. */
  networkAllowed: boolean;
  /** Shortcuts the frame must pass back to 9hub, e.g. "ctrl+space". */
  forwardShortcuts: string[];
}

// Cards

export interface CardAction {
  id: string;
  label: string;
  icon?: 'open' | 'focus' | 'send' | 'copy' | 'download' | 'refresh' | 'close';
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
}

export interface CardImage {
  /** A raster image Blob, a `data:image/...;base64,` URL, or an attachment of this plugin. */
  source: Blob | string | { attachmentId: string };
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface CardSurface {
  /** A `card` surface from the manifest. */
  id: string;
  data?: Payload;
  /** Initial height in CSS pixels; the frame reports its own afterwards. */
  height?: number;
}

export interface CardInput {
  id: string;
  title: string;
  badge?: string;
  subtitle?: string;
  icon?: AdeCardIcon;
  accent?: AdeCardAccent;
  status?: AdeCardStatus;
  statusLabel?: string;
  placement?: AdeCardPlacement;
  pinnable?: boolean;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  dismissible?: boolean;
  targetHerdrId?: string;
  /** Close the card when the user sends a prompt to the agent it is shown under. Ignored while pinned. */
  dismissOnPrompt?: boolean;
  /**
   * The host must render this without loading anything from another origin, and confirm a link
   * before opening it, as for `link.open`.
   */
  bodyMarkdown?: string;
  images?: CardImage[];
  meta?: { label: string; value: string }[];
  actions?: CardAction[];
  surface?: CardSurface;
}

/** A field set to `undefined` is cleared. */
export type CardPatch = Partial<Omit<CardInput, 'id'>>;

// Windows

export interface WindowHeader {
  title?: string;
  subtitle?: string;
  icon?: AdeCardIcon;
  badge?: string;
  badgeTone?: 'muted' | 'blue' | 'yellow' | 'green' | 'red';
}

export interface WindowSize {
  width: number;
  height: number;
}

export interface WindowInput extends WindowHeader {
  /** Stable within the plugin. Opening it again focuses the existing window. */
  id: string;
  /** A `window` surface from the manifest. */
  surfaceId: string;
  title: string;
  defaultSize?: WindowSize;
  minSize?: WindowSize;
  minimized?: boolean;
  data?: Payload;
}

export type WindowPatch = WindowHeader & { data?: Payload };

export interface WindowState {
  id: string;
  open: boolean;
  minimized: boolean;
  focused: boolean;
}

// Attachments, agents and images

/** No hub path or URL: a plugin only learns these fields. */
export interface AttachmentInfo {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
}

export interface PromptInput {
  text?: string;
  attachmentIds?: string[];
  /** Defaults to the Lead agent. */
  targetHerdrId?: string;
  focusPrompt?: boolean;
}

export interface AgentSendInput {
  message: string;
  attachmentIds?: string[];
  skillSlug?: string;
}

export interface ImageInput {
  name: string;
  mimeType: string;
  data: Blob;
  /** A temporary attachment the plugin may use and delete. */
  attachmentId?: string;
  /** The agent the image belongs to, if any: the natural recipient of a reply. */
  targetHerdrId?: string;
}

export interface MessageTarget {
  role?: 'background';
  surface?: string;
  instance?: string;
}

export interface ShortcutPress {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export type NotifyKind = 'info' | 'success' | 'warning' | 'error';

export type { CommandInvocation };
