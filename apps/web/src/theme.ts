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
  /** Terminal colors of a theme family that has its own; otherwise the One Dark / One Light set. */
  ansi?: ITheme;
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

// ============================================================================
// Catppuccin (https://github.com/catppuccin/catppuccin, MIT)
// ============================================================================

function catppuccin(flavor: string, notes: string, c: Record<
  'base' | 'mantle' | 'crust' | 'surface0' | 'surface1' | 'surface2' | 'overlay' | 'subtext0' | 'subtext1' |
  'text' | 'blue' | 'mauve' | 'green' | 'yellow' | 'red' | 'teal' | 'pink' | 'rosewater', string
>, isLight = false): ThemeTokens {
  const tint = (hex: string) =>
    `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, 0.14)`;
  // The light flavor keeps its grays on the other side of the scale, and its terminal on the base color.
  const black = isLight ? c.subtext1 : c.surface1;
  const brightBlack = isLight ? c.subtext0 : c.surface2;
  const white = isLight ? c.surface2 : c.subtext1;
  const brightWhite = isLight ? c.surface1 : c.subtext0;
  return {
    id: `catppuccin-${flavor.toLowerCase().replace('é', 'e')}`,
    name: `Catppuccin ${flavor}`,
    variant: isLight ? 'Light' : 'Dark',
    notes,
    isLight,
    bgMain: c.base,
    bgChrome: c.mantle,
    bgElevated: isLight ? c.crust : c.surface0,
    bgPty: isLight ? c.base : c.crust,
    border: isLight ? c.surface0 : c.surface1,
    borderSubtle: isLight ? c.crust : c.surface0,
    textPrimary: c.text,
    textSecondary: c.subtext0,
    textMuted: c.overlay,
    blue: c.blue,
    purple: c.mauve,
    green: c.green,
    yellow: c.yellow,
    red: c.red,
    cyan: c.teal,
    canvasDot: isLight ? c.surface0 : c.surface1,
    diffAddBg: tint(c.green),
    diffDelBg: tint(c.red),
    ansi: {
      cursor: c.rosewater,
      selectionBackground: `${c.surface2}66`,
      black, brightBlack, white, brightWhite,
      red: c.red, green: c.green, yellow: c.yellow, blue: c.blue, magenta: c.pink, cyan: c.teal,
      brightRed: c.red, brightGreen: c.green, brightYellow: c.yellow, brightBlue: c.blue,
      brightMagenta: c.pink, brightCyan: c.teal,
    },
  };
}

export const CATPPUCCIN_THEMES: Record<string, ThemeTokens> = Object.fromEntries([
  catppuccin('Latte', 'Soft pastel daylight.', {
    base: '#eff1f5', mantle: '#e6e9ef', crust: '#dce0e8', surface0: '#ccd0da', surface1: '#bcc0cc',
    surface2: '#acb0be', overlay: '#7c7f93', subtext0: '#6c6f85', subtext1: '#5c5f77', text: '#4c4f69',
    blue: '#1e66f5', mauve: '#8839ef', green: '#40a02b', yellow: '#df8e1d', red: '#d20f39',
    teal: '#179299', pink: '#ea76cb', rosewater: '#dc8a78',
  }, true),
  catppuccin('Frappé', 'Muted pastels, the lightest of the dark flavors.', {
    base: '#303446', mantle: '#292c3c', crust: '#232634', surface0: '#414559', surface1: '#51576d',
    surface2: '#626880', overlay: '#838ba7', subtext0: '#a5adce', subtext1: '#b5bfe2', text: '#c6d0f5',
    blue: '#8caaee', mauve: '#ca9ee6', green: '#a6d189', yellow: '#e5c890', red: '#e78284',
    teal: '#81c8be', pink: '#f4b8e4', rosewater: '#f2d5cf',
  }),
  catppuccin('Macchiato', 'Medium-dark with gentle contrast.', {
    base: '#24273a', mantle: '#1e2030', crust: '#181926', surface0: '#363a4f', surface1: '#494d64',
    surface2: '#5b6078', overlay: '#8087a2', subtext0: '#a5adcb', subtext1: '#b8c0e0', text: '#cad3f5',
    blue: '#8aadf4', mauve: '#c6a0f6', green: '#a6da95', yellow: '#eed49f', red: '#ed8796',
    teal: '#8bd5ca', pink: '#f5bde6', rosewater: '#f4dbd6',
  }),
  catppuccin('Mocha', 'The darkest, richest flavor.', {
    base: '#1e1e2e', mantle: '#181825', crust: '#11111b', surface0: '#313244', surface1: '#45475a',
    surface2: '#585b70', overlay: '#7f849c', subtext0: '#a6adc8', subtext1: '#bac2de', text: '#cdd6f4',
    blue: '#89b4fa', mauve: '#cba6f7', green: '#a6e3a1', yellow: '#f9e2af', red: '#f38ba8',
    teal: '#94e2d5', pink: '#f5c2e7', rosewater: '#f5e0dc',
  }),
].map((theme) => [theme.id, theme]));

// ============================================================================
// VS Code built-in themes (https://github.com/microsoft/vscode, MIT)
// ============================================================================

const ansiSet = (colors: string): ITheme => {
  const [black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] = colors.split(' ');
  return {
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite,
  };
};

// VS Code's default integrated-terminal colors.
const VSCODE_DARK_ANSI: ITheme = {
  ...ansiSet('#000000 #cd3131 #0dbc79 #e5e510 #2472c8 #bc3fbc #11a8cd #e5e5e5 #666666 #f14c4c #23d18b #f5f543 #3b8eea #d670d6 #29b8db #e5e5e5'),
  cursor: '#aeafad',
  selectionBackground: '#264f7899',
};
const VSCODE_LIGHT_ANSI: ITheme = {
  ...ansiSet('#000000 #cd3131 #107c10 #949800 #0451a5 #bc05bc #0598bc #555555 #666666 #cd3131 #14ce14 #b5ba00 #0451a5 #bc05bc #0598bc #a5a5a5'),
  cursor: '#000000',
  selectionBackground: '#add6ff99',
};
const SOLARIZED_ANSI = ansiSet('#073642 #dc322f #859900 #b58900 #268bd2 #d33682 #2aa198 #eee8d5 #002b36 #cb4b16 #586e75 #657b83 #839496 #6c71c4 #93a1a1 #fdf6e3');

/** Columns: bgMain bgChrome bgElevated bgPty border borderSubtle textPrimary textSecondary textMuted. */
function vscode(
  id: string, name: string, notes: string, surfaces: string, accents: string, ansi: ITheme, isLight = false,
): ThemeTokens {
  const [bgMain, bgChrome, bgElevated, bgPty, border, borderSubtle, textPrimary, textSecondary, textMuted] = surfaces.split(' ');
  const [blue, purple, green, yellow, red, cyan] = accents.split(' ');
  const tint = (hex: string) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, 0.14)`;
  return {
    id, name, variant: isLight ? 'Light' : 'Dark', notes, isLight,
    bgMain, bgChrome, bgElevated, bgPty, border, borderSubtle, textPrimary, textSecondary, textMuted,
    blue, purple, green, yellow, red, cyan,
    canvasDot: border,
    diffAddBg: tint(green),
    diffDelBg: tint(red),
    ansi,
  };
}

export const VSCODE_THEMES: Record<string, ThemeTokens> = Object.fromEntries([
  vscode('vscode-dark-modern', 'Dark Modern', "VS Code's current default.",
    '#1f1f1f #181818 #2b2b2b #181818 #3c3c3c #2b2b2b #cccccc #9d9d9d #6e7681',
    '#4daafc #c586c0 #6a9955 #dcdcaa #f85149 #4ec9b0', VSCODE_DARK_ANSI),
  vscode('vscode-dark-plus', 'Dark+', 'The classic VS Code dark.',
    '#1e1e1e #252526 #2d2d30 #1e1e1e #454545 #333333 #d4d4d4 #a0a0a0 #767676',
    '#569cd6 #c586c0 #6a9955 #dcdcaa #f44747 #4ec9b0', VSCODE_DARK_ANSI),
  vscode('vscode-light-modern', 'Light Modern', "VS Code's current light default.",
    '#ffffff #f8f8f8 #eeeeee #ffffff #cecece #e5e5e5 #3b3b3b #616161 #868686',
    '#005fb8 #af00db #008000 #895503 #e51400 #267f99', VSCODE_LIGHT_ANSI, true),
  vscode('vscode-light-plus', 'Light+', 'The classic VS Code light.',
    '#ffffff #f3f3f3 #e8e8e8 #ffffff #cecece #e7e7e7 #1f1f1f #555555 #777777',
    '#0000ff #af00db #008000 #795e26 #cd3131 #267f99', VSCODE_LIGHT_ANSI, true),
  vscode('vscode-monokai', 'Monokai', 'Vivid accents on warm olive.',
    '#272822 #1e1f1c #3e3d32 #272822 #49483e #34352f #f8f8f2 #c2c2bf #88846f',
    '#66d9ef #ae81ff #a6e22e #e6db74 #f92672 #a1efe4', {
      ...ansiSet('#333333 #c4265e #86b42b #b3b42b #6a7ec8 #8c6bc8 #56adbc #e3e3dd #666666 #f92672 #a6e22e #e2e22e #819aff #ae81ff #66d9ef #f8f8f2'),
      cursor: '#f8f8f0', selectionBackground: '#878b9180',
    }),
  vscode('vscode-solarized-dark', 'Solarized Dark', 'Low-contrast teal-blue.',
    '#002b36 #00212b #073642 #002b36 #0f4a5a #073642 #93a1a1 #839496 #586e75',
    '#268bd2 #6c71c4 #859900 #b58900 #dc322f #2aa198',
    { ...SOLARIZED_ANSI, cursor: '#d30102', selectionBackground: '#274642cc' }),
  vscode('vscode-solarized-light', 'Solarized Light', 'Low-contrast warm paper.',
    '#fdf6e3 #eee8d5 #e6dfca #fdf6e3 #d3cbb7 #e6dfca #586e75 #657b83 #93a1a1',
    '#268bd2 #6c71c4 #859900 #b58900 #dc322f #2aa198',
    { ...SOLARIZED_ANSI, cursor: '#657b83', selectionBackground: '#eee8d5' }, true),
].map((theme) => [theme.id, theme]));

/** Every theme that can be chosen in Settings. */
export const THEMES: Record<string, ThemeTokens> = { ...ONE_DARK_PRO_THEMES, ...CATPPUCCIN_THEMES, ...VSCODE_THEMES };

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

  if (t.ansi) {
    return { background: bg, foreground: fg, cursorAccent: bg, ...t.ansi, cursor: overrides?.cursor || t.ansi.cursor };
  }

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

/** High-contrast foreground color for text on t.blue / t.purple accent buttons. */
export function getAccentTextColor(t: ThemePalette): string {
  return isLightTheme(t) ? '#ffffff' : t.bgPty;
}

/** Syncs global CSS custom properties on :root so scrollbars, placeholders & focus rings follow the active theme. */
export function syncThemeCssVars(t: ThemePalette): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const light = isLightTheme(t);
  root.style.setProperty('--niu-bg-main', t.bgMain);
  root.style.setProperty('--niu-bg-chrome', t.bgChrome);
  root.style.setProperty('--niu-bg-elevated', t.bgElevated);
  root.style.setProperty('--niu-border', t.border);
  root.style.setProperty('--niu-border-subtle', t.borderSubtle);
  root.style.setProperty('--niu-text-primary', t.textPrimary);
  root.style.setProperty('--niu-text-secondary', t.textSecondary);
  root.style.setProperty('--niu-text-muted', t.textMuted);
  root.style.setProperty('--niu-blue', t.blue);
  root.style.setProperty('--niu-purple', t.purple);
  root.style.setProperty('--niu-green', t.green);
  root.style.setProperty('--niu-yellow', t.yellow);
  root.style.setProperty('--niu-red', t.red);
  root.style.setProperty('--niu-cyan', t.cyan);
  root.style.setProperty('--niu-on-accent', light ? '#ffffff' : t.bgPty);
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
