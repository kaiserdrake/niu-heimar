import type { ITheme } from '@xterm/xterm';
import type { AgentNode } from './types';

/** Colors shared by every themed component. */
export interface ThemePalette {
  bgMain: string;
  bgChrome: string;
  bgElevated: string;
  bgPty: string;
  border: string;
  borderSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  blue: string;
  purple: string;
  green: string;
  yellow: string;
  red: string;
  cyan: string;
  diffAddBg: string;
  diffDelBg: string;
}

/** A selectable theme: palette plus metadata shown in Settings. */
export interface ThemeTokens extends ThemePalette {
  id: string;
  name: string;
  variant: string;
  notes: string;
  canvasDot: string;
  isLight?: boolean;
}

// ============================================================================
// One Dark Pro Theme Family (Configured inside Settings)
// ============================================================================

export const ONE_DARK_PRO_THEMES: Record<string, ThemeTokens> = {
  'one-dark-pro': {
    id: 'one-dark-pro',
    name: 'One Dark Pro',
    variant: 'Classic',
    notes: 'Balanced Atom One Dark Pro palette.',
    bgMain: '#282c34',
    bgChrome: '#21252b',
    bgElevated: '#2c313a',
    bgPty: '#1e2227',
    border: '#3b4048',
    borderSubtle: '#2c313a',
    textPrimary: '#abb2bf',
    textSecondary: '#868d9a',
    textMuted: '#636b78',
    blue: '#61afef',
    purple: '#c678dd',
    green: '#98c379',
    yellow: '#e5c07b',
    red: '#e06c75',
    cyan: '#56b6c2',
    canvasDot: '#3b4048',
    diffAddBg: 'rgba(152, 195, 121, 0.14)',
    diffDelBg: 'rgba(224, 108, 117, 0.14)',
  },
  'one-dark-pro-darker': {
    id: 'one-dark-pro-darker',
    name: 'One Dark Pro Darker',
    variant: 'Darker',
    notes: 'Deeper canvas for long terminal sessions.',
    bgMain: '#23272e',
    bgChrome: '#1e2227',
    bgElevated: '#282c34',
    bgPty: '#181b20',
    border: '#343a44',
    borderSubtle: '#262b33',
    textPrimary: '#abb2bf',
    textSecondary: '#868d9a',
    textMuted: '#5e6673',
    blue: '#61afef',
    purple: '#c678dd',
    green: '#98c379',
    yellow: '#e5c07b',
    red: '#e06c75',
    cyan: '#56b6c2',
    canvasDot: '#343a44',
    diffAddBg: 'rgba(152, 195, 121, 0.14)',
    diffDelBg: 'rgba(224, 108, 117, 0.14)',
  },
  'one-dark-pro-flat': {
    id: 'one-dark-pro-flat',
    name: 'One Dark Pro Night Flat',
    variant: 'Night Flat',
    notes: 'Minimal surface contrast, crisp monochrome chrome.',
    bgMain: '#1f2329',
    bgChrome: '#1f2329',
    bgElevated: '#282d35',
    bgPty: '#191d22',
    border: '#323842',
    borderSubtle: '#262b33',
    textPrimary: '#b5bcc9',
    textSecondary: '#848b97',
    textMuted: '#5d6572',
    blue: '#61afef',
    purple: '#c678dd',
    green: '#98c379',
    yellow: '#e5c07b',
    red: '#e06c75',
    cyan: '#56b6c2',
    canvasDot: '#323842',
    diffAddBg: 'rgba(152, 195, 121, 0.13)',
    diffDelBg: 'rgba(224, 108, 117, 0.13)',
  },
  'one-light-pro': {
    id: 'one-light-pro',
    name: 'One Light Pro',
    variant: 'Light',
    notes: 'High-legibility daylight companion.',
    isLight: true,
    bgMain: '#fafafa',
    bgChrome: '#f0f0f1',
    bgElevated: '#e6e6e8',
    bgPty: '#ffffff',
    border: '#d0d0d6',
    borderSubtle: '#e2e2e7',
    textPrimary: '#383a42',
    textSecondary: '#5c606b',
    textMuted: '#7c808c',
    blue: '#4078f2',
    purple: '#a626a4',
    green: '#50a14f',
    yellow: '#b77900',
    red: '#d93f33',
    cyan: '#0184bc',
    canvasDot: '#d4d4d8',
    diffAddBg: 'rgba(80, 161, 79, 0.13)',
    diffDelBg: 'rgba(217, 63, 51, 0.13)',
  },
};

/** Returns true if a ThemePalette represents a light surface. */
export function isLightTheme(t: ThemePalette): boolean {
  const hex = t.bgMain.replace('#', '');
  if (hex.length !== 6) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6;
}

/** Builds a contrast-verified xterm.js ANSI color theme from a ThemePalette. */
export function getXtermTheme(
  t: ThemePalette,
  overrides?: { background?: string; foreground?: string; cursor?: string }
): ITheme {
  const light = isLightTheme(t);
  const bg = overrides?.background || t.bgPty;
  const fg = overrides?.foreground || t.textPrimary;
  const cursor = overrides?.cursor || t.blue;

  if (light) {
    return {
      background: bg,
      foreground: fg,
      cursor,
      cursorAccent: bg,
      selectionBackground: 'rgba(64, 120, 242, 0.22)',
      black: '#383a42',
      red: '#e45649',
      green: '#50a14f',
      yellow: '#c18401',
      blue: '#4078f2',
      magenta: '#a626a4',
      cyan: '#0184bc',
      white: '#fafafa',
      brightBlack: '#696c77',
      brightRed: '#ca1243',
      brightGreen: '#3b8c3b',
      brightYellow: '#986801',
      brightBlue: '#2962e0',
      brightMagenta: '#8a1e88',
      brightCyan: '#006a99',
      brightWhite: '#ffffff',
    };
  }

  return {
    background: bg,
    foreground: fg,
    cursor,
    cursorAccent: bg,
    selectionBackground: 'rgba(97, 175, 239, 0.28)',
    black: '#1e2227',
    red: '#e06c75',
    green: '#98c379',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#abb2bf',
    brightBlack: '#5c6370',
    brightRed: '#e06c75',
    brightGreen: '#98c379',
    brightYellow: '#e5c07b',
    brightBlue: '#61afef',
    brightMagenta: '#c678dd',
    brightCyan: '#56b6c2',
    brightWhite: '#ffffff',
  };
}

/** Syncs global CSS custom properties on :root so scrollbars, placeholders & focus rings follow the active theme. */
export function syncThemeCssVars(t: ThemePalette): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const light = isLightTheme(t);
  root.style.setProperty('--niu-bg-main', t.bgMain);
  root.style.setProperty('--niu-bg-chrome', t.bgChrome);
  root.style.setProperty('--niu-bg-elevated', t.bgElevated);
  root.style.setProperty('--niu-text-primary', t.textPrimary);
  root.style.setProperty('--niu-text-secondary', t.textSecondary);
  root.style.setProperty('--niu-text-muted', t.textMuted);
  root.style.setProperty('--niu-focus-ring', t.blue);
  root.style.setProperty('--niu-scrollbar-thumb', light ? 'rgba(0, 0, 0, 0.18)' : 'rgba(255, 255, 255, 0.14)');
  root.style.setProperty('--niu-scrollbar-hover', light ? 'rgba(0, 0, 0, 0.32)' : 'rgba(255, 255, 255, 0.26)');
  root.style.setProperty('--niu-hover-surface', light ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.06)');
  root.style.setProperty('--niu-prompt-selection', light ? 'rgba(64, 120, 242, 0.22)' : 'rgba(97, 175, 239, 0.28)');
  root.style.colorScheme = light ? 'light' : 'dark';
}

export function getProviderColor(provider: string, t: ThemePalette): string {
  switch (provider) {
    case 'claude':
      return t.yellow;
    case 'codex':
      return isLightTheme(t) ? '#4c5fd5' : '#8b9dff';
    case 'gemini-neon':
      return t.blue;
    case 'opencode':
      return t.purple;
    case 'ollama':
      return t.green;
    default:
      return t.cyan;
  }
}

/** Border color for an agent's processing status; matches the session status dots. */
export function getAgentStatusColor(status: AgentNode['status'], t: ThemePalette): string {
  switch (status) {
    case 'working':
      return t.blue;
    case 'blocked':
      return t.yellow;
    case 'done':
      return t.green;
    case 'error':
      return t.red;
    default:
      return t.border;
  }
}

export interface FontOption {
  id: string;
  label: string;
  stack: string;
}

export const IDE_FONT_OPTIONS: FontOption[] = [
  {
    id: 'jetbrains-nerd',
    label: 'JetBrains Mono Nerd Font',
    stack:
      '"JetBrainsMono Nerd Font", "JetBrainsMono Nerd Font Mono", "JetBrainsMono NF", "JetBrainsMono NFM", "JetBrains Mono", monospace',
  },
  {
    id: 'fira-code-nerd',
    label: 'Fira Code Nerd Font',
    stack: '"FiraCode Nerd Font", "Fira Code", monospace',
  },
  {
    id: 'meslo-nerd',
    label: 'MesloLGS Nerd Font',
    stack: '"MesloLGS NF", "MesloLGS Nerd Font", Menlo, monospace',
  },
  {
    id: 'cascadia-nerd',
    label: 'Cascadia Code',
    stack: '"CaskaydiaCove Nerd Font", "Cascadia Code", monospace',
  },
  {
    id: 'inter',
    label: 'Inter (System Sans)',
    stack: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  {
    id: 'system-mono',
    label: 'System Monospace',
    stack: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
];

export const DEFAULT_FONT_ID = 'jetbrains-nerd';
export const DEFAULT_FONT_SIZE = 12;
export const FONT_SIZE_OPTIONS = [10, 11, 12, 13, 14, 15, 16] as const;

export const DEFAULT_VIEW_SCALE = 100;
export const VIEW_SCALE_OPTIONS = [80, 90, 100, 110, 125, 150] as const;

export function resolveFontStack(fontId: string): string {
  return (IDE_FONT_OPTIONS.find((f) => f.id === fontId) || IDE_FONT_OPTIONS[0]).stack;
}

export function syncFontCssVars(fontId: string, fontSize: number): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--niu-font-family', resolveFontStack(fontId));
  root.style.setProperty('--niu-font-size', `${fontSize}px`);
}

export function syncViewScale(scalePercent: number): void {
  if (typeof document === 'undefined') return;
  const clamped = Math.max(75, Math.min(175, scalePercent));
  const factor = clamped / 100;
  const root = document.documentElement;
  root.style.setProperty('--niu-view-scale', String(factor));
  root.style.zoom = clamped === 100 ? '' : `${clamped}%`;
  window.requestAnimationFrame(() => {
    window.dispatchEvent(new Event('resize'));
  });
}
