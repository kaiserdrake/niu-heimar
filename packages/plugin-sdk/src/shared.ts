// Types and checks used by both the in-page API (v1) and the sandboxed protocol (v2).
// No imports, so the hub can use it without React.

export const DOMAINS = ['PERSONAL', 'WORK', 'EXTRAS'] as const;
export const CAPABILITIES = [
  'agents:send',
  'attachments',
  'skills:read',
  'storage',
  'ade:cards',
  'windows',
  'prompt:attach',
  'files:save',
  'links:open',
] as const;
export type DomainName = typeof DOMAINS[number];
export type Capability = typeof CAPABILITIES[number];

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

export interface ThemeInfo {
  tokens: ThemeTokens;
  fontSize: number;
  viewScale: number;
  fontFamily?: string;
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

export const PLUGIN_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+([\w.-]+))?$/;

export function isSemver(version: string): boolean {
  const match = semver.exec(version);
  if (!match) return false;
  const [, , , , pre, build] = match;
  return [pre, build].every(part => !part || part.split('.').every(id => /^[A-Za-z0-9-]+$/.test(id)))
    && !pre?.split('.').some(id => /^0\d+$/.test(id));
}

/** Control characters, line separators and text-direction controls. */
export const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** One-line text that is safe to draw in 9hub's own UI. */
export function isDisplayText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength && !!value.trim() && !UNSAFE_TEXT.test(value);
}

/** Order-independent comparison form of a shortcut such as "Alt+A". */
export function shortcutKey(value: string): string {
  return value.toLowerCase().split('+').map(part => part.trim()).sort().join('+');
}
