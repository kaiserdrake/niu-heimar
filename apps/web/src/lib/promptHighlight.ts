import type { CSSProperties } from 'react';
import { isLightTheme, type ThemePalette } from '../theme';
import type { RoutingConfig, SkillRecord } from '../types';
import { modelMentions } from './suggest';

export type PromptTokenKind =
  | 'plain'
  | 'skill'
  | 'route'
  | 'command'
  | 'agent'
  | 'file'
  | 'flag';

export interface PromptToken {
  kind: PromptTokenKind;
  text: string;
}

export interface PromptHighlightContext {
  skills?: SkillRecord[];
  routing?: RoutingConfig | null;
  commandLabels?: string[];
}

const BUILTIN_MULTIWORD_COMMANDS = [
  '/session new',
  '/note new',
  '/note bookmarks',
  '/research ls',
];

const FILE_EXT_RE = /\.[a-zA-Z]{1,8}(?::\d+(?:-\d+)?)?$/;
const TRAILING_PUNCT_RE = /[.,;:!?)}\]]+$/;

function isWordBoundaryBefore(text: string, idx: number): boolean {
  if (idx <= 0) return true;
  const ch = text[idx - 1];
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '(' || ch === '[';
}

function isLineStart(text: string, idx: number): boolean {
  if (idx <= 0) return true;
  return text[idx - 1] === '\n' || text[idx - 1] === '\r';
}

function normalizeSlash(slug: string): string {
  const trimmed = slug.trim().toLowerCase();
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Tokenizes an ADE chat prompt for inline syntax highlighting:
 * - Skills (`/skill-slug`)
 * - Agent delegation routes (`/delegate <route>`, `/route <route>`)
 * - Slash commands (`/btw`, `/spawn`, `/session new`, `/research`, etc.)
 * - Agent / model mentions (`@claude-sonnet-4-6`, `@gpt-5.4`, `@planner`)
 * - File mentions (`@apps/web/src/App.tsx`, `@README.md`)
 * - CLI flags (`--dry-run`, `--verbose`)
 */
export function tokenizePrompt(
  text: string,
  ctx?: PromptHighlightContext,
): PromptToken[] {
  if (!text) return [];

  const skillSlugs = new Set<string>();
  if (ctx?.skills) {
    for (const sk of ctx.skills) {
      if (sk.enabled && sk.slug) {
        skillSlugs.add(normalizeSlash(sk.slug));
      }
    }
  }

  const routeKeys = new Set<string>();
  if (ctx?.routing) {
    for (const key of Object.keys(ctx.routing.roles || {})) {
      routeKeys.add(key.toLowerCase());
    }
    for (const key of Object.keys(ctx.routing.taskRoutes || {})) {
      routeKeys.add(key.toLowerCase());
    }
  }

  const knownModels = new Set<string>();
  if (ctx?.routing) {
    for (const m of modelMentions(ctx.routing)) {
      knownModels.add(m.name.toLowerCase());
    }
  }

  const multiWordCommands = new Set<string>(BUILTIN_MULTIWORD_COMMANDS);
  if (ctx?.commandLabels) {
    for (const raw of ctx.commandLabels) {
      const label = raw.trim().toLowerCase();
      if (label.startsWith('/') && label.includes(' ')) {
        multiWordCommands.add(label);
      }
    }
  }
  const sortedMultiWord = [...multiWordCommands].sort((a, b) => b.length - a.length);

  // Single-pass scanner for candidate tokens:
  // 1) /delegate <arg> or /route <arg> or /slug
  // 2) @mention (agent, model, or file path)
  // 3) --flag
  const candidateRe = /\/[a-zA-Z][\w:-]*|@[\w./:-]+|--[a-zA-Z][\w-]*/g;

  const tokens: PromptToken[] = [];
  let cursor = 0;

  const pushPlain = (segment: string) => {
    if (!segment) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === 'plain') {
      prev.text += segment;
    } else {
      tokens.push({ kind: 'plain', text: segment });
    }
  };

  let match: RegExpExecArray | null;
  while ((match = candidateRe.exec(text)) !== null) {
    const start = match.index;
    if (start < cursor) continue;

    if (!isWordBoundaryBefore(text, start)) {
      continue;
    }

    const raw = match[0];

    // 1. Slash tokens: multi-word commands, /delegate|/route, skills, or slash commands
    if (raw.startsWith('/')) {
      // Multi-word slash commands at the start of a line (e.g. "/session new", "/note bookmarks")
      if (isLineStart(text, start)) {
        const remainingLower = text.slice(start).toLowerCase();
        let matchedMulti: string | null = null;
        for (const cmd of sortedMultiWord) {
          if (remainingLower.startsWith(cmd)) {
            const afterIdx = start + cmd.length;
            const afterChar = text[afterIdx];
            if (!afterChar || /[\s),.;:!?]/.test(afterChar)) {
              matchedMulti = text.slice(start, afterIdx);
              break;
            }
          }
        }
        if (matchedMulti) {
          pushPlain(text.slice(cursor, start));
          tokens.push({ kind: 'command', text: matchedMulti });
          cursor = start + matchedMulti.length;
          candidateRe.lastIndex = cursor;
          continue;
        }
      }

      const end = start + raw.length;
      const nextChar = text[end];
      // Reject file paths like /etc/hosts, /api/sessions, or /foo.ts (but allow trailing sentence period)
      const isPathContinuation =
        nextChar === '/' ||
        nextChar === '-' ||
        (nextChar === '.' && Boolean(text[end + 1] && /\w/.test(text[end + 1]))) ||
        Boolean(nextChar && /\w/.test(nextChar));
      if (isPathContinuation) {
        continue;
      }

      const lower = raw.toLowerCase();

      // /delegate <route> or /route <route>
      if (lower === '/delegate' || lower === '/route') {
        let routeEnd = end;
        const argMatch = /^ ([\w-]+)/.exec(text.slice(end));
        if (argMatch) {
          const argAfter = text[end + argMatch[0].length];
          const argValidBoundary = !argAfter || !/[\w./-]/.test(argAfter);
          if (argValidBoundary && (routeKeys.size === 0 || routeKeys.has(argMatch[1].toLowerCase()))) {
            routeEnd = end + argMatch[0].length;
          }
        }
        pushPlain(text.slice(cursor, start));
        tokens.push({ kind: 'route', text: text.slice(start, routeEnd) });
        cursor = routeEnd;
        candidateRe.lastIndex = cursor;
        continue;
      }

      // Skill vs general slash command
      const kind: PromptTokenKind = skillSlugs.has(lower) ? 'skill' : 'command';
      pushPlain(text.slice(cursor, start));
      tokens.push({ kind, text: raw });
      cursor = end;
      continue;
    }

    // 2. @mentions: agent / model invocations vs @file paths
    if (raw.startsWith('@')) {
      const cleaned = raw.replace(TRAILING_PUNCT_RE, '');
      const body = cleaned.slice(1);
      if (!body || !/[a-zA-Z0-9]/.test(body)) {
        continue;
      }
      const bodyLower = body.toLowerCase();
      const isModel = knownModels.has(bodyLower);
      const isFile = !isModel && (body.includes('/') || FILE_EXT_RE.test(body));
      const kind: PromptTokenKind = isFile ? 'file' : 'agent';

      pushPlain(text.slice(cursor, start));
      tokens.push({ kind, text: cleaned });
      cursor = start + cleaned.length;
      candidateRe.lastIndex = cursor;
      continue;
    }

    // 3. CLI flags (--flag, --dry-run)
    if (raw.startsWith('--')) {
      const end = start + raw.length;
      const nextChar = text[end];
      if (nextChar && /[\w./-]/.test(nextChar)) {
        continue;
      }
      pushPlain(text.slice(cursor, start));
      tokens.push({ kind: 'flag', text: raw });
      cursor = end;
    }
  }

  if (cursor < text.length) {
    pushPlain(text.slice(cursor));
  }

  return tokens;
}

/**
 * Returns theme-aware inline styles for a highlighted prompt token.
 * Never alters font-weight, padding, margin, or border so backdrop text metrics
 * stay pixel-identical to the transparent textarea overlay.
 */
export function getPromptTokenStyle(
  kind: PromptTokenKind,
  t: ThemePalette,
): CSSProperties | undefined {
  if (kind === 'plain') return undefined;

  const tintAlpha = isLightTheme(t) ? '1f' : '26';

  switch (kind) {
    case 'skill': {
      const bg = `${t.purple}${tintAlpha}`;
      return {
        color: t.purple,
        backgroundColor: bg,
        boxShadow: `0 0 0 1px ${bg}`,
      };
    }
    case 'route': {
      const bg = `${t.blue}${tintAlpha}`;
      return {
        color: t.blue,
        backgroundColor: bg,
        boxShadow: `0 0 0 1px ${bg}`,
      };
    }
    case 'command': {
      const bg = `${t.cyan}${tintAlpha}`;
      return {
        color: t.cyan,
        backgroundColor: bg,
        boxShadow: `0 0 0 1px ${bg}`,
      };
    }
    case 'agent': {
      const bg = `${t.green}${tintAlpha}`;
      return {
        color: t.green,
        backgroundColor: bg,
        boxShadow: `0 0 0 1px ${bg}`,
      };
    }
    case 'file': {
      const bg = `${t.yellow}${isLightTheme(t) ? '1c' : '22'}`;
      return {
        color: t.yellow,
        backgroundColor: bg,
        boxShadow: `0 0 0 1px ${bg}`,
      };
    }
    case 'flag':
      return {
        color: t.yellow,
      };
  }
}
