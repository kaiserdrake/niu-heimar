import React, { createContext, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  FileCode2,
  FileDiff,
  FilePenLine,
  FilePlus2,
  Info,
  Lightbulb,
  Link2,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  Search,
  ShieldAlert,
  Terminal,
  TextSelect,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';

import { TerminalContextMenu, type TerminalContextMenuGroup } from './components/TerminalContextMenu';
import { TerminalSearchBar } from './components/TerminalSearchBar';
import { TRANSCRIPT_SEARCH_LIMIT, transcriptHighlightCss, useTranscriptSearch } from './hooks/useTranscriptSearch';
import { SearchRevealContext } from './lib/transcriptSearch';
import { isLightTheme, type ThemePalette } from './theme';
import { copyTextToClipboard, isSearchHotkey } from './XtermPane';

// ============================================================================
// Shared Types (subset matching App.tsx & apps/hub/src/types.ts)
// ============================================================================

/** Alias kept for existing imports; the palette lives in ./theme. */
export type HerdrThemeTokens = ThemePalette;

export interface RunActivityDiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface RunActivityDiff {
  filePath: string;
  additions: number;
  removals: number;
  lines: RunActivityDiffLine[];
  truncated?: boolean;
}

export interface HerdrActivityItem {
  id: string;
  kind: 'tool' | 'worker' | 'thinking' | 'status' | 'text';
  label: string;
  toolVerb?: string;
  command?: string;
  target?: string;
  detail?: string;
  outputPreview?: string;
  outputFull?: string;
  outputLineCount?: number;
  diff?: RunActivityDiff;
  /** Headline argument, e.g. the command, relative path or search pattern. */
  headArg?: string;
  /** Plain-language note from the agent on what the call does. */
  description?: string;
  /** One-line outcome shown in place of raw output. */
  resultSummary?: string;
  /** Files a shell command edited. */
  diffs?: RunActivityDiff[];
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  provider?: string;
  herdrId?: string;
}

export interface HerdrAgentSummary {
  id: string;
  herdr_id: string;
  name: string;
  role: string;
  provider: string;
  model: string;
  status: 'idle' | 'working' | 'blocked' | 'done' | 'error';
}

// ============================================================================
// Provider Metadata & Custom Icons (Claude Code, Codex, Gemini, OpenCode, Ollama)
// ============================================================================

export interface ProviderMeta {
  id: string;
  displayName: string;
  shortName: string;
  accent: string;
  badgeBg: string;
}

export function resolveProviderKey(provider?: string, model?: string, role?: string): string {
  const p = (provider || '').toLowerCase();
  const m = (model || '').toLowerCase();
  const r = (role || '').toLowerCase();
  // An explicit provider always wins over model-name heuristics, so the same model
  // (e.g. claude-sonnet) served by Antigravity is not mistaken for Claude Code.
  if (p === 'gemini-neon' || p === 'gemini' || p === 'antigravity') return 'gemini';
  if (p === 'opencode') return 'opencode';
  if (p === 'ollama') return 'ollama';
  if (p.includes('grok') || m.includes('grok')) {
    return 'grok';
  }
  if (p.includes('codex') || m.includes('codex') || m.startsWith('gpt-') || m.startsWith('o3') || m.startsWith('o4')) {
    return 'codex';
  }
  if (p === 'claude' || m.includes('claude') || m.includes('sonnet') || m.includes('opus') || m.includes('haiku')) {
    return 'claude';
  }
  if (p === 'gemini' || p === 'gemini-neon' || m.includes('gemini')) {
    return 'gemini';
  }
  if (p === 'opencode') return 'opencode';
  if (p === 'ollama') return 'ollama';
  if (p === 'shell' || r === 'tests' || r === 'shell') return 'shell';
  return p || 'gemini';
}

export function getProviderMeta(
  provider: string | undefined,
  t: HerdrThemeTokens,
  model?: string,
  role?: string
): ProviderMeta {
  const key = resolveProviderKey(provider, model, role);
  const light = isLightTheme(t);
  const isAntigravity = ['gemini-neon', 'antigravity'].includes((provider || '').toLowerCase());
  switch (key) {
    case 'claude':
      return {
        id: 'claude',
        displayName: 'Claude Code',
        shortName: 'Claude',
        accent: light ? '#c45b38' : '#d97757',
        badgeBg: light ? 'rgba(196, 91, 56, 0.12)' : 'rgba(217, 119, 87, 0.14)',
      };
    case 'codex':
      return {
        id: 'codex',
        displayName: 'Codex',
        shortName: 'Codex',
        accent: light ? '#4c5fd5' : '#b4b8c5',
        badgeBg: light ? 'rgba(76, 95, 213, 0.12)' : 'rgba(180, 184, 197, 0.14)',
      };
    case 'grok':
      return {
        id: 'grok',
        displayName: 'Grok',
        shortName: 'Grok',
        accent: light ? '#383a42' : '#d4d4d8',
        badgeBg: light ? 'rgba(56, 58, 66, 0.1)' : 'rgba(212, 212, 216, 0.14)',
      };
    case 'gemini':
      return {
        id: 'gemini',
        displayName: isAntigravity ? 'Antigravity' : 'Gemini',
        shortName: isAntigravity ? 'Antigravity' : 'Gemini',
        accent: t.blue,
        badgeBg: `${t.blue}22`,
      };
    case 'opencode':
      return {
        id: 'opencode',
        displayName: 'OpenCode',
        shortName: 'OpenCode',
        accent: t.purple,
        badgeBg: `${t.purple}22`,
      };
    case 'ollama':
      return {
        id: 'ollama',
        displayName: 'Ollama',
        shortName: 'Ollama',
        accent: t.green,
        badgeBg: `${t.green}22`,
      };
    case 'shell':
      return {
        id: 'shell',
        displayName: 'Terminal',
        shortName: 'Shell',
        accent: t.green,
        badgeBg: `${t.green}20`,
      };
    default:
      return {
        id: key,
        displayName: provider || 'Agent',
        shortName: provider || 'Agent',
        accent: t.cyan,
        badgeBg: `${t.cyan}22`,
      };
  }
}

export function ProviderIcon({
  provider,
  model,
  role,
  size = 15,
  color,
  t,
}: {
  provider?: string;
  model?: string;
  role?: string;
  size?: number;
  /** Replaces the provider's accent colour. */
  color?: string;
  t: HerdrThemeTokens;
}) {
  const base = getProviderMeta(provider, t, model, role);
  const meta = color ? { ...base, accent: color } : base;

  if (meta.id === 'claude') {
    // Anthropic / Claude warm-coral starburst glyph
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="Claude"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2"
            stroke={meta.accent}
            strokeWidth="1.65"
            strokeLinecap="round"
          />
          <circle cx="8" cy="8" r="1.6" fill={meta.accent} />
        </svg>
      </span>
    );
  }

  if (meta.id === 'codex') {
    // OpenAI / Codex swirl knot glyph
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="Codex"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.8" stroke={meta.accent} strokeWidth="1.35" strokeDasharray="3.2 1.8" />
          <path
            d="M8 4.4c1.9 0 3.4 1.5 3.4 3.4S9.9 11.2 8 11.2 4.6 9.7 4.6 7.8 6.1 4.4 8 4.4Z"
            stroke={meta.accent}
            strokeWidth="1.25"
          />
          <path d="M8 2.4v2.6M8 11v2.6M2.7 5.2l2.3 1.3M11 9.5l2.3 1.3M13.3 5.2L11 6.5M5 9.5l-2.3 1.3" stroke={meta.accent} strokeWidth="1.15" strokeLinecap="round" />
        </svg>
      </span>
    );
  }

  if (meta.id === 'grok') {
    // xAI / Grok monochrome slash badge
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="Grok"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="3" width="12" height="10" rx="2" fill={meta.accent} />
          <path d="M5 10.5L11 5.5M5.5 6l3 4.5" stroke={t.bgMain} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
    );
  }

  if (meta.id === 'gemini') {
    // Gemini 4-point sparkle glyph
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="Gemini"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 1.4C8.5 5.1 10.9 7.5 14.6 8C10.9 8.5 8.5 10.9 8 14.6C7.5 10.9 5.1 8.5 1.4 8C5.1 7.5 7.5 5.1 8 1.4Z"
            fill={meta.accent}
          />
        </svg>
      </span>
    );
  }

  if (meta.id === 'opencode') {
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="OpenCode"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M5.5 4.2L2.2 8l3.3 3.8M10.5 4.2L13.8 8l-3.3 3.8M9 3.5L7 12.5"
            stroke={meta.accent}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }

  if (meta.id === 'ollama') {
    return (
      <span
        className="inline-flex items-center justify-center shrink-0"
        style={{ width: size, height: size }}
        title="Ollama"
      >
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.2" stroke={meta.accent} strokeWidth="1.5" />
          <circle cx="6.2" cy="7.5" r="1" fill={meta.accent} />
          <circle cx="9.8" cy="7.5" r="1" fill={meta.accent} />
          <path d="M6.3 10.3c.6.6 2.8.6 3.4 0" stroke={meta.accent} strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
      title={meta.displayName}
    >
      <Terminal className="w-3.5 h-3.5" style={{ color: meta.accent }} />
    </span>
  );
}

export function NiuCrescentSpinner({
  size = 13,
  color = '#e5a93c',
  strokeWidth = 2.1,
}: {
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="niu-spin shrink-0"
      aria-hidden="true"
    >
      <path
        d="M12.8 4.6A5.6 5.6 0 1 0 13.6 8"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NiuStatusGlyph({
  status,
  hcState,
  size = 13,
  t,
}: {
  status?: 'idle' | 'working' | 'blocked' | 'done' | 'error';
  hcState?: string;
  size?: number;
  t: HerdrThemeTokens;
}) {
  if (status === 'working') {
    return <NiuCrescentSpinner size={size} color={t.yellow} />;
  }
  if (status === 'done' || hcState === 'finished') {
    return (
      <span
        className="inline-flex items-center justify-center rounded-full shrink-0"
        style={{
          width: size,
          height: size,
          border: `1.4px solid ${t.green}`,
          color: t.green,
        }}
        title="Done"
      >
        <Check className="w-2 h-2" strokeWidth={2.8} />
      </span>
    );
  }
  if (status === 'blocked') {
    return (
      <span
        className="inline-block rounded-full shrink-0"
        style={{ width: Math.max(7, size - 5), height: Math.max(7, size - 5), backgroundColor: t.yellow }}
        title="Waiting for input"
      />
    );
  }
  if (status === 'error') {
    return (
      <span
        className="inline-block rounded-full shrink-0"
        style={{ width: Math.max(7, size - 5), height: Math.max(7, size - 5), backgroundColor: t.red }}
        title="Error"
      />
    );
  }
  return (
    <span
      className="inline-block rounded-full shrink-0"
      style={{ width: Math.max(7, size - 5), height: Math.max(7, size - 5), backgroundColor: t.green }}
      title="Ready"
    />
  );
}

// ============================================================================
// Spinner & Formatters
// ============================================================================

export function HerdrRingSpinner({
  size = 13,
  color,
  strokeWidth = 2,
}: {
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="animate-spin shrink-0"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.6" stroke={color} strokeOpacity="0.22" strokeWidth={strokeWidth} />
      <path d="M13.6 8A5.6 5.6 0 1 1 8 2.4" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </svg>
  );
}

function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

// ============================================================================
// Unified Diff Parser & Inline Diff Renderer
// ============================================================================

export function parseUnifiedDiffFiles(rawDiff: string): RunActivityDiff[] {
  if (!rawDiff || !rawDiff.trim()) return [];
  const lines = rawDiff.replace(/\r\n/g, '\n').split('\n');
  const files: RunActivityDiff[] = [];
  let current: RunActivityDiff | null = null;
  let oldLine = 1;
  let newLine = 1;

  const ensureCurrent = (name = 'changes.diff') => {
    if (!current) {
      current = { filePath: name, additions: 0, removals: 0, lines: [] };
      files.push(current);
    }
    return current;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = /b\/(.+)$/.exec(line);
      current = { filePath: m ? m[1] : 'file', additions: 0, removals: 0, lines: [] };
      files.push(current);
      oldLine = 1;
      newLine = 1;
      continue;
    }
    if (line.startsWith('+++ b/')) {
      const target = ensureCurrent(line.slice(6).trim());
      target.filePath = line.slice(6).trim() || target.filePath;
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) {
      continue;
    }
    if (line.startsWith('@@')) {
      const target = ensureCurrent();
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
      }
      target.lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const target = ensureCurrent();
      target.additions++;
      target.lines.push({ kind: 'add', newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      const target = ensureCurrent();
      target.removals++;
      target.lines.push({ kind: 'del', oldLine: oldLine++, text: line.slice(1) });
    } else if (current && (line.startsWith(' ') || line === '')) {
      current.lines.push({ kind: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line.startsWith(' ') ? line.slice(1) : '' });
    }
  }

  return files.filter((f) => f.lines.length > 0);
}

export function InlineDiffBlock({
  diff,
  t,
  compact = false,
  showHeader = false,
  plain = false,
}: {
  diff: RunActivityDiff;
  t: HerdrThemeTokens;
  compact?: boolean;
  showHeader?: boolean;
  /** TUI look: no frame, hunks separated by dots. */
  plain?: boolean;
}) {
  const [userExpanded, setExpanded] = useState(!compact || diff.lines.length <= 14);
  const [copied, setCopied] = useState(false);
  const reveal = useContext(SearchRevealContext);
  const expanded = userExpanded || Boolean(reveal?.(...diff.lines.slice(10).map((l) => l.text)));

  const visibleLines = expanded ? diff.lines : diff.lines.slice(0, 10);
  const hiddenCount = Math.max(0, diff.lines.length - visibleLines.length);

  const handleCopy = () => {
    const raw = diff.lines
      .map((l) => (l.kind === 'add' ? `+${l.text}` : l.kind === 'del' ? `-${l.text}` : l.kind === 'hunk' ? l.text : ` ${l.text}`))
      .join('\n');
    void navigator.clipboard?.writeText(raw);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      className={`overflow-hidden font-mono text-[length:var(--niu-font-size)] leading-[1.45] ${plain ? '' : 'rounded-md'}`}
      style={plain ? undefined : { border: `1px solid ${t.borderSubtle}`, backgroundColor: t.bgMain }}
    >
      {showHeader && (
        <div
          className="px-2.5 py-1 flex items-center justify-between gap-2 text-[length:calc(var(--niu-font-size)*0.9)]"
          style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}` }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileDiff className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
            <span className="truncate font-medium" style={{ color: t.textPrimary }}>
              {diff.filePath}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {diff.additions > 0 && (
              <span className="font-semibold" style={{ color: t.green }}>
                +{diff.additions}
              </span>
            )}
            {diff.removals > 0 && (
              <span className="font-semibold" style={{ color: t.red }}>
                -{diff.removals}
              </span>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="p-0.5 rounded hover:opacity-80"
              style={{ color: t.textMuted }}
              title="Copy diff"
            >
              {copied ? <Check className="w-3 h-3" style={{ color: t.green }} /> : <Copy className="w-3 h-3" />}
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto py-0.5">
        {visibleLines.map((line, idx) => {
          const isAdd = line.kind === 'add';
          const isDel = line.kind === 'del';
          const isHunk = line.kind === 'hunk';
          const lineNum = isAdd ? line.newLine : isDel ? line.oldLine : line.newLine ?? line.oldLine;
          if (plain && isHunk) {
            return idx === 0 ? null : (
              <div key={idx} className="px-2 select-none" style={{ color: t.textMuted }}>
                ...
              </div>
            );
          }
          return (
            <div
              key={idx}
              className="flex items-start px-2 whitespace-pre"
              style={{
                backgroundColor: isAdd
                  ? t.diffAddBg
                  : isDel
                    ? t.diffDelBg
                    : isHunk
                      ? `${t.blue}12`
                      : 'transparent',
                color: isAdd ? t.textPrimary : isDel ? t.textPrimary : isHunk ? t.blue : t.textSecondary,
              }}
            >
              <span
                data-search-skip
                className="w-8 shrink-0 text-right pr-2 select-none text-[length:calc(var(--niu-font-size)*0.9)]"
                style={{ color: t.textMuted }}
              >
                {isHunk ? '' : lineNum ?? ''}
              </span>
              <span
                data-search-skip
                className="w-4 shrink-0 select-none font-bold"
                style={{ color: isAdd ? t.green : isDel ? t.red : t.textMuted }}
              >
                {isAdd ? '+' : isDel ? '-' : isHunk ? '' : ' '}
              </span>
              <span className="flex-1 min-w-0">{line.text || ' '}</span>
            </div>
          );
        })}
      </div>

      {(hiddenCount > 0 || diff.truncated) && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full px-3 py-1 text-left text-[length:calc(var(--niu-font-size)*0.9)] hover:opacity-90 transition-opacity"
          style={
            plain
              ? { color: t.textMuted }
              : { backgroundColor: t.bgChrome, borderTop: `1px solid ${t.borderSubtle}`, color: t.textMuted }
          }
        >
          {expanded
            ? 'Hide diff lines'
            : `+ ${hiddenCount} more ${hiddenCount === 1 ? 'line' : 'lines'} (click to expand)`}
        </button>
      )}
    </div>
  );
}

export type BlockedResolutionKind =
  | 'waiting'
  | 'approved'
  | 'approved_once'
  | 'rejected'
  | 'resolved';

export interface BlockedNoticeResolution {
  kind: BlockedResolutionKind;
  label: string;
  detail?: string;
}

export interface BlockedResolutionRecord {
  herdrId: string;
  kind: Exclude<BlockedResolutionKind, 'waiting'>;
  optionLabel?: string;
  resolvedAt: number;
}

export interface HerdrAgentBrief {
  herdr_id: string;
  name?: string;
  role?: string;
  provider?: string;
  status?: string;
}

export interface ParsedBlockedNotice {
  targetHerdrId: string;
  reason: string;
  cleanSummary: string;
  hasInspectAction: boolean;
}

export type PromptTurnItem =
  | { kind: 'user-prompt'; text: string }
  | { kind: 'agent-message'; from: string; body: string }
  | { kind: 'blocked-notice'; notice: ParsedBlockedNotice; rawBody: string }
  | { kind: 'system-notice'; body: string };

export function classifyBlockedOptionResolution(
  optionLabel: string,
  optionKind?: 'approve' | 'deny' | 'neutral'
): Exclude<BlockedResolutionKind, 'waiting'> {
  const lower = optionLabel.toLowerCase();
  if (optionKind === 'deny' || /\b(no|deny|reject|cancel|decline|abort|skip|esc)\b/.test(lower)) {
    return 'rejected';
  }
  if (/\b(once|this time|allow once|single)\b/.test(lower)) {
    return 'approved_once';
  }
  if (optionKind === 'approve' || /\b(yes|allow|approve|accept|always|confirm|continue|ok)\b/.test(lower)) {
    return 'approved';
  }
  return 'resolved';
}

function resolutionLabelForKind(kind: Exclude<BlockedResolutionKind, 'waiting'>): string {
  switch (kind) {
    case 'approved':
      return 'Approved';
    case 'approved_once':
      return 'Approved once';
    case 'rejected':
      return 'Rejected';
    default:
      return 'Resolved';
  }
}

const BLOCKED_BODY_RE =
  /^([a-zA-Z0-9_-]+)\s+is\s+blocked(?:\s*\(([^)]+)\))?\.?(?:\s*See:\s*hc\s+read\s+([a-zA-Z0-9_-]+)\.?)?$/i;

export function parseBlockedNoticeBody(body: string): ParsedBlockedNotice | null {
  const m = BLOCKED_BODY_RE.exec(body.trim());
  if (!m) return null;
  const targetHerdrId = m[1];
  const reason = (m[2] || 'attention').trim().toLowerCase();
  const cleanSummary =
    reason === 'permission'
      ? 'permission'
      : reason === 'auth'
        ? 'authentication'
        : reason === 'input'
          ? 'input'
          : reason;
  return {
    targetHerdrId,
    reason,
    cleanSummary,
    hasInspectAction: Boolean(m[3] || targetHerdrId),
  };
}

export function splitPromptTurnItems(input: string): PromptTurnItem[] {
  const items: PromptTurnItem[] = [];
  const hcRegex = /<hc(?:\s+from="([^"]+)")?>([\s\S]*?)<\/hc>/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = hcRegex.exec(input)) !== null) {
    if (match.index > last) {
      const before = input.slice(last, match.index).trim();
      if (before) items.push({ kind: 'user-prompt', text: before });
    }
    const from = match[1]?.trim();
    const body = match[2].trim();
    if (from) {
      items.push({ kind: 'agent-message', from, body });
    } else {
      const parsed = parseBlockedNoticeBody(body);
      if (parsed) {
        items.push({ kind: 'blocked-notice', notice: parsed, rawBody: body });
      } else if (body) {
        items.push({ kind: 'system-notice', body });
      }
    }
    last = match.index + match[0].length;
  }
  if (last < input.length) {
    const rest = input.slice(last).trim();
    if (rest) items.push({ kind: 'user-prompt', text: rest });
  }
  return items;
}

function resolveBlockedNoticeState({
  targetHerdrId,
  reason,
  blockIndex,
  segmentIndex,
  blocks,
  activeBlockedPrompts,
  agentsById,
  resolutionsByHerdrId,
}: {
  targetHerdrId: string;
  reason: string;
  blockIndex: number;
  segmentIndex: number;
  blocks: NiuTranscriptBlock[];
  activeBlockedPrompts?: Array<{ herdrId: string }>;
  agentsById: Map<string, HerdrAgentBrief>;
  resolutionsByHerdrId?: Record<string, BlockedResolutionRecord[]>;
}): BlockedNoticeResolution {
  // Count ordinal index of this blocked notice for targetHerdrId and detect subsequent activity
  let ordinal = 0;
  let hasLaterNotice = false;
  let hasSubsequentActivity = false;

  for (let bi = 0; bi < blocks.length; bi++) {
    const blk = blocks[bi];
    if (blk.kind === 'prompt') {
      const segs = splitPromptTurnItems(blk.text || '');
      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si];
        const isBefore = bi < blockIndex || (bi === blockIndex && si < segmentIndex);
        const isAfter = bi > blockIndex || (bi === blockIndex && si > segmentIndex);
        if (seg.kind === 'blocked-notice' && seg.notice.targetHerdrId === targetHerdrId) {
          if (isBefore) ordinal++;
          if (isAfter) {
            hasLaterNotice = true;
            hasSubsequentActivity = true;
          }
        } else if (isAfter && seg.kind === 'agent-message' && seg.from === targetHerdrId) {
          hasSubsequentActivity = true;
        }
      }
    } else if (bi > blockIndex) {
      if (blk.kind === 'hc-report' && (blk.workerHerdrId === targetHerdrId || blk.from === targetHerdrId)) {
        hasSubsequentActivity = true;
      } else if (blk.kind === 'run' && blk.workerHerdrId === targetHerdrId && blk.status === 'done') {
        hasSubsequentActivity = true;
      }
    }
  }

  const records = resolutionsByHerdrId?.[targetHerdrId] || [];
  const matchedRecord =
    records[ordinal] ||
    (!hasLaterNotice && records.length > 0 && hasSubsequentActivity ? records[records.length - 1] : undefined);

  // Tier 1: Explicit resolution record
  if (matchedRecord) {
    return {
      kind: matchedRecord.kind,
      label: resolutionLabelForKind(matchedRecord.kind),
      detail: matchedRecord.optionLabel,
    };
  }

  // Tier 2: Subsequent activity in transcript (multi-item turns / reloads)
  if (hasSubsequentActivity) {
    return { kind: 'resolved', label: 'Resolved' };
  }

  // Tier 3: Live blocked state (only for the latest notice for this agent)
  const isCurrentlyBlocked =
    Boolean(activeBlockedPrompts?.some((p) => p.herdrId === targetHerdrId)) ||
    agentsById.get(targetHerdrId)?.status === 'blocked';
  if (isCurrentlyBlocked && !hasLaterNotice) {
    const waitingLabel =
      reason === 'auth'
        ? 'Waiting for auth'
        : reason === 'input'
          ? 'Waiting for input'
          : 'Waiting for approval';
    return { kind: 'waiting', label: waitingLabel };
  }

  // Tier 4: Historical fallback
  return { kind: 'resolved', label: 'Resolved' };
}

function AgentMessageCard({
  from,
  body,
  agent,
  onJumpToAgent,
  t,
}: {
  from: string;
  body: string;
  agent?: HerdrAgentBrief;
  onJumpToAgent?: (herdrId: string) => void;
  t: HerdrThemeTokens;
}) {
  const light = isLightTheme(t);
  const agentLabel = agent?.name || agent?.role;
  return (
    <div className="flex justify-start">
      <div
        className="max-w-[82%] rounded-xl px-4 py-3 text-[length:var(--niu-font-size)] leading-relaxed break-words space-y-2"
        style={{
          backgroundColor: light ? `${t.yellow}10` : `${t.yellow}14`,
          border: `1px solid ${light ? `${t.yellow}44` : `${t.yellow}38`}`,
          borderLeft: `3px solid ${t.yellow}`,
          color: t.textPrimary,
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 min-w-0">
            <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" style={{ color: t.yellow }} />
            <span className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono" style={{ color: t.textMuted }}>
              from
            </span>
            <span
              className="px-1.5 py-0.5 rounded font-mono text-[length:calc(var(--niu-font-size)*0.9)] font-semibold shrink-0"
              style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}
            >
              {from}
            </span>
            {agentLabel && agentLabel !== from && (
              <span className="text-[length:var(--niu-font-size)] font-medium truncate" style={{ color: t.textPrimary }}>
                {agentLabel}
              </span>
            )}
          </div>
          {onJumpToAgent && (
            <button
              type="button"
              onClick={() => onJumpToAgent(from)}
              className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono inline-flex items-center gap-0.5 shrink-0 transition-colors hover:underline"
              style={{ color: t.textMuted }}
              title={`Open ${from} in TUI`}
            >
              <span>Open TUI</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          )}
        </div>
        <div className="min-w-0">
          <RichTerminalText text={body} t={t} parseHc={false} />
        </div>
      </div>
    </div>
  );
}

function BlockedNoticeCard({
  notice,
  agent,
  resolution,
  onJumpToAgent,
  t,
}: {
  notice: ParsedBlockedNotice;
  agent?: HerdrAgentBrief;
  resolution: BlockedNoticeResolution;
  onJumpToAgent?: (herdrId: string) => void;
  t: HerdrThemeTokens;
}) {
  const light = isLightTheme(t);
  const agentLabel = agent?.name || agent?.role;
  const isWaiting = resolution.kind === 'waiting';
  const isApproved = resolution.kind === 'approved' || resolution.kind === 'approved_once';
  const isRejected = resolution.kind === 'rejected';

  const cardBg = isWaiting
    ? light
      ? `${t.yellow}12`
      : `${t.yellow}16`
    : isApproved
      ? light
        ? `${t.green}0e`
        : `${t.green}10`
      : isRejected
        ? light
          ? `${t.red}0e`
          : `${t.red}10`
        : t.bgChrome;

  const cardBorder = isWaiting
    ? light
      ? `${t.yellow}55`
      : `${t.yellow}4d`
    : isApproved
      ? light
        ? `${t.green}40`
        : `${t.green}36`
      : isRejected
        ? light
          ? `${t.red}40`
          : `${t.red}36`
        : light
          ? t.border
          : t.borderSubtle;

  const accentColor = isWaiting ? t.yellow : isApproved ? t.green : isRejected ? t.red : t.textMuted;

  const pillBg = isWaiting
    ? `${t.yellow}24`
    : isApproved
      ? `${t.green}22`
      : isRejected
        ? `${t.red}22`
        : t.bgElevated;

  const pillColor = isWaiting ? t.yellow : isApproved ? t.green : isRejected ? t.red : t.textSecondary;

  const statusVerb = isWaiting
    ? notice.reason === 'input'
      ? 'needs input'
      : `is waiting for ${notice.cleanSummary}`
    : `requested ${notice.cleanSummary}`;

  return (
    <div className="flex justify-start">
      <div
        className="max-w-[82%] rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[length:var(--niu-font-size)]"
        style={{
          backgroundColor: cardBg,
          border: `1px solid ${cardBorder}`,
          borderLeft: `3px solid ${accentColor}`,
          color: t.textPrimary,
        }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {isWaiting ? (
            <ShieldAlert className="w-4 h-4 shrink-0" style={{ color: t.yellow }} />
          ) : isRejected ? (
            <XCircle className="w-4 h-4 shrink-0" style={{ color: t.red }} />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: isApproved ? t.green : t.textMuted }} />
          )}
          <span
            className="px-1.5 py-0.5 rounded font-mono text-[length:calc(var(--niu-font-size)*0.9)] font-semibold shrink-0"
            style={{ backgroundColor: `${accentColor}22`, color: isWaiting || isApproved || isRejected ? accentColor : t.textPrimary }}
          >
            {notice.targetHerdrId}
          </span>
          {agentLabel && agentLabel !== notice.targetHerdrId && (
            <span className="font-medium truncate" style={{ color: t.textPrimary }}>
              {agentLabel}
            </span>
          )}
          <span style={{ color: t.textSecondary }}>{statusVerb}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[length:calc(var(--niu-font-size)*0.9)] font-mono font-semibold"
            style={{ backgroundColor: pillBg, color: pillColor }}
            title={resolution.detail || resolution.label}
          >
            {isWaiting && (
              <span
                className="w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ backgroundColor: t.yellow }}
              />
            )}
            {resolution.label}
          </span>
          {onJumpToAgent && notice.hasInspectAction && (
            <button
              type="button"
              onClick={() => onJumpToAgent(notice.targetHerdrId)}
              className="px-2 py-0.5 rounded-md font-mono text-[length:calc(var(--niu-font-size)*0.9)] inline-flex items-center gap-0.5 transition-colors hover:brightness-110"
              style={{
                backgroundColor: t.bgMain,
                border: `1px solid ${t.borderSubtle}`,
                color: t.textSecondary,
              }}
              title={`Inspect ${notice.targetHerdrId} in TUI`}
            >
              <span>Inspect TUI</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SystemNoticeCard({ body, t }: { body: string; t: HerdrThemeTokens }) {
  return (
    <div className="flex justify-start">
      <div
        className="max-w-[82%] rounded-xl px-4 py-2.5 text-[length:var(--niu-font-size)] leading-relaxed break-words space-y-1.5"
        style={{
          backgroundColor: t.bgChrome,
          border: `1px solid ${t.borderSubtle}`,
          borderLeft: `3px solid ${t.cyan}`,
          color: t.textPrimary,
        }}
      >
        <div className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono font-semibold uppercase tracking-wide" style={{ color: t.cyan }}>
          Agent notice
        </div>
        <div className="min-w-0">
          <RichTerminalText text={body} t={t} parseHc={false} />
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Rich Terminal Text (fenced diff blocks, code blocks, inter-agent callouts)
// ============================================================================

type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'hc'; from?: string; body: string };

function parseRichSegments(input: string, parseHc = true): TextSegment[] {
  const segments: TextSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;

  const pushMarkdownAndCode = (chunk: string) => {
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    fenceRegex.lastIndex = 0;
    while ((match = fenceRegex.exec(chunk)) !== null) {
      if (match.index > lastIndex) {
        const before = chunk.slice(lastIndex, match.index).trim();
        if (before) segments.push({ kind: 'text', text: before });
      }
      segments.push({ kind: 'code', lang: (match[1] || '').toLowerCase(), code: match[2].replace(/\n$/, '') });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < chunk.length) {
      const rest = chunk.slice(lastIndex).trim();
      if (rest) segments.push({ kind: 'text', text: rest });
    }
  };

  if (!parseHc) {
    pushMarkdownAndCode(input);
    return segments;
  }

  const hcRegex = /<hc(?:\s+from="([^"]+)")?>([\s\S]*?)<\/hc>/g;
  let hcLast = 0;
  let hcMatch: RegExpExecArray | null;
  while ((hcMatch = hcRegex.exec(input)) !== null) {
    if (hcMatch.index > hcLast) {
      pushMarkdownAndCode(input.slice(hcLast, hcMatch.index));
    }
    segments.push({ kind: 'hc', from: hcMatch[1], body: hcMatch[2].trim() });
    hcLast = hcMatch.index + hcMatch[0].length;
  }
  if (hcLast < input.length) {
    pushMarkdownAndCode(input.slice(hcLast));
  }

  return segments;
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'finally', 'for', 'from', 'function', 'if',
  'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'of', 'private',
  'protected', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this', 'throw',
  'try', 'type', 'typeof', 'var', 'void', 'while', 'yield',
  // Python / Rust / Shell / SQL
  'def', 'elif', 'except', 'lambda', 'pass', 'raise', 'with', 'as', 'and', 'or', 'not',
  'fn', 'impl', 'match', 'mod', 'mut', 'pub', 'ref', 'self', 'struct', 'trait', 'use', 'where',
  'then', 'fi', 'done', 'esac', 'echo', 'export', 'local', 'select', 'insert', 'update', 'values',
]);

const CODE_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'None', 'True', 'False']);

function highlightCode(code: string, lang: string, t: HerdrThemeTokens): React.ReactNode[] {
  const isHashComment = /^(sh|bash|zsh|shell|py|python|yaml|yml|toml|rb|ruby|dockerfile|env|ini|conf)?$/.test(lang);
  const tokenRegex = new RegExp(
    [
      // 1: Block or line comments
      `(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*${isHashComment ? '|(?<=^|[\\s;])#[^\\n]*' : ''})`,
      // 2: Strings (double, single, backtick)
      `("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)`,
      // 3: Paths / URLs
      `((?:https?:\\/\\/|~\\/|\\.\\.?\\/|\\/(?:[\\w.-]+\\/)+)[\\w./:@#?=&%~+-]+)`,
      // 4: Numbers / hex / units
      `(\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:px|rem|em|vh|vw|ms|s|%|kB|MB|GB)?)\\b)`,
      // 5: CLI flags (--foo, -x)
      `((?<=^|\\s)--?[a-zA-Z][\\w-]*)`,
      // 6: Identifiers
      `(\\b[A-Za-z_$][\\w$]*\\b)`,
    ].join('|'),
    'gm'
  );

  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;

  while ((m = tokenRegex.exec(code)) !== null) {
    if (m.index > last) nodes.push(code.slice(last, m.index));
    const tok = m[0];
    const key = `c-${k++}`;
    const after = code.slice(m.index + tok.length);

    if (m[1]) {
      nodes.push(
        <span key={key} className="italic" style={{ color: t.textMuted }}>
          {tok}
        </span>
      );
    } else if (m[2]) {
      // JSON / object property key ("foo":)
      const isKey = /^\s*:/.test(after);
      nodes.push(
        <span key={key} style={{ color: isKey ? t.red : t.green }}>
          {tok}
        </span>
      );
    } else if (m[3]) {
      nodes.push(
        <span key={key} style={{ color: t.cyan }}>
          {tok}
        </span>
      );
    } else if (m[4]) {
      nodes.push(
        <span key={key} style={{ color: t.yellow }}>
          {tok}
        </span>
      );
    } else if (m[5]) {
      nodes.push(
        <span key={key} style={{ color: t.purple }}>
          {tok}
        </span>
      );
    } else if (m[6]) {
      if (CODE_KEYWORDS.has(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.purple }}>
            {tok}
          </span>
        );
      } else if (CODE_LITERALS.has(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.yellow }}>
            {tok}
          </span>
        );
      } else if (/^\s*\(/.test(after)) {
        nodes.push(
          <span key={key} style={{ color: t.blue }}>
            {tok}
          </span>
        );
      } else if (/^\s*:/.test(after)) {
        nodes.push(
          <span key={key} style={{ color: t.cyan }}>
            {tok}
          </span>
        );
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
        nodes.push(
          <span key={key} style={{ color: t.yellow }}>
            {tok}
          </span>
        );
      } else {
        nodes.push(tok);
      }
    }
    last = m.index + tok.length;
  }

  if (last < code.length) nodes.push(code.slice(last));
  return nodes;
}

export const TerminalSendContext = createContext<((code: string) => void) | null>(null);

function CopyableCodeBlock({ lang, code, t }: { lang: string; code: string; t: HerdrThemeTokens }) {
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const sendToTerminal = useContext(TerminalSendContext);
  const highlighted = useMemo(() => highlightCode(code, lang, t), [code, lang, t]);
  return (
    <div
      className="rounded-md overflow-hidden font-mono text-[length:var(--niu-font-size)]"
      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.borderSubtle}` }}
    >
      <div
        className="px-2.5 py-1 flex items-center justify-between text-[length:calc(var(--niu-font-size)*0.9)]"
        style={{ backgroundColor: t.bgChrome, borderBottom: `1px solid ${t.borderSubtle}`, color: t.textMuted }}
      >
        <span>{lang || 'output'}</span>
        <div data-search-skip className="flex items-center gap-2.5">
          {sendToTerminal && (
            <button
              type="button"
              onClick={() => {
                sendToTerminal(code);
                setSent(true);
                window.setTimeout(() => setSent(false), 1600);
              }}
              className="flex items-center gap-1 hover:opacity-80"
              style={{ color: sent ? t.green : t.textSecondary }}
              title="Paste directly into Terminal view (without auto-running)"
            >
              {sent ? <Check className="w-3 h-3" /> : <Terminal className="w-3 h-3" />}
              <span>{sent ? 'Sent' : 'Term'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }}
            className="flex items-center gap-1 hover:opacity-80"
            style={{ color: copied ? t.green : t.textSecondary }}
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
      <pre className="p-2.5 overflow-x-auto leading-relaxed" style={{ color: t.textPrimary }}>
        {highlighted}
      </pre>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Lightweight Markdown (no HTML, no innerHTML): headings, lists, quotes, rules,
// GFM-style pipe tables, paragraphs, and inline code / bold / italic / links,
// plus syntax coloring for paths, URLs, quoted values, CLI flags, numbers, and
// status/boolean literals in assistant Stream output.
// ----------------------------------------------------------------------------

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

function renderPlainWithSyntax(text: string, t: HerdrThemeTokens, keyPrefix: string): React.ReactNode[] {
  const syntaxRegex = new RegExp(
    [
      // 1: URLs
      `(https?:\\/\\/[^\\s)<>"']+)`,
      // 2: File paths (~/..., /foo/bar.ts:12-34, ./foo/bar, apps/web/src/App.tsx:10)
      `((?:~\\/|\\.\\.?\\/|\\/(?:[\\w.-]+\\/)+|(?:[\\w.-]+\\/)+)[\\w.-]+(?:\\.[a-zA-Z0-9]{1,8})?(?::\\d+(?:-\\d+)?|#L\\d+(?:-L\\d+)?)?)`,
      // 3: Standalone filenames with common code extensions (App.tsx:12, server.ts, package.json)
      `(\\b[\\w-]+\\.(?:tsx?|jsx?|css|scss|html|json|md|yml|yaml|toml|sh|rs|py|go|sql|env)(?::\\d+(?:-\\d+)?)?\\b)`,
      // 4: Quoted strings/values ("..." or '...')
      `("(?:\\\\.|[^"\\\\\\n]){1,120}"|(?<!\\w)'(?:\\\\.|[^'\\\\\\n]){1,120}'(?!\\w))`,
      // 5: CLI flags (--flag, --foo-bar)
      `((?<=^|[\\s(])--[a-zA-Z][\\w-]*)`,
      // 6: Numbers with units, percentages, hex, HTTP status, or exit codes
      `(\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:px|rem|em|vh|vw|ms|s|%|kB|MB|GB)|[245]\\d{2}(?=\\s|$))\\b)`,
      // 7: Booleans / nullish literals
      `(\\b(?:true|false|null|undefined)\\b)`,
      // 8: Status glyphs (✓, ✔, ✗, ●)
      `([✓✔✗●])`,
      // 9: Slash commands (/view, /spawn, /skills, /delegate, /commit, etc.)
      `((?<=^|[\\s(])\\/[a-zA-Z][\\w:-]*(?![\\w./-]))`,
    ].join('|'),
    'g'
  );

  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = syntaxRegex.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-s${idx++}`;

    if (m[1]) {
      out.push(
        <a
          key={key}
          href={tok}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:opacity-80"
          style={{ color: t.blue }}
        >
          {tok}
        </a>
      );
    } else if (m[2] || m[3]) {
      out.push(
        <span
          key={key}
          className="px-1 rounded text-[1em]"
          style={{ backgroundColor: `${t.cyan}14`, color: t.cyan }}
        >
          {tok}
        </span>
      );
    } else if (m[4]) {
      out.push(
        <span key={key} style={{ color: t.green }}>
          {tok}
        </span>
      );
    } else if (m[5]) {
      out.push(
        <span key={key} style={{ color: t.purple }}>
          {tok}
        </span>
      );
    } else if (m[6] || m[7]) {
      out.push(
        <span key={key} style={{ color: t.yellow }}>
          {tok}
        </span>
      );
    } else if (m[8]) {
      const glyphColor = tok === '✗' ? t.red : tok === '●' ? t.blue : t.green;
      out.push(
        <span key={key} style={{ color: glyphColor }}>
          {tok}
        </span>
      );
    } else if (m[9]) {
      out.push(
        <span
          key={key}
          className="px-1.5 py-0.5 rounded font-mono text-[1em] font-semibold"
          style={{ backgroundColor: `${t.purple}24`, color: t.purple }}
        >
          {tok}
        </span>
      );
    }
    last = m.index + tok.length;
  }

  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderInlineMarkdown(text: string, t: HerdrThemeTokens, keyPrefix: string): React.ReactNode[] {
  // Underscore emphasis needs non-word characters around it so snake_case identifiers stay intact.
  const pattern =
    /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w))|(\*(?!\s)[^*\n]+?(?<!\s)\*|(?<!\w)_[^_\n]+_(?!\w))|(\[[^\]\n]+\]\([^)\s]+\))/g;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(...renderPlainWithSyntax(text.slice(last, m.index), t, `${keyPrefix}-p${i}`));
    }
    const token = m[0];
    const key = `${keyPrefix}-${i++}`;
    if (m[1]) {
      const inner = token.slice(1, -1);
      const isVal = /^(true|false|null|undefined|\d+(?:\.\d+)?(?:px|%|ms|s|kB|MB)?)$/.test(inner.trim());
      const isPath = /^(~\/|\.\.?\/|\/[\w.-]+\/|[\w.-]+\/[\w./-]+|[\w-]+\.(?:tsx?|jsx?|css|html|json|md|sh|rs|py|go))$/.test(inner.trim());
      nodes.push(
        <code
          key={key}
          className="px-1 rounded text-[1em]"
          style={{
            backgroundColor: t.bgElevated,
            color: isVal ? t.yellow : isPath ? t.blue : t.cyan,
          }}
        >
          {inner}
        </code>
      );
    } else if (m[2]) {
      nodes.push(
        <strong key={key} className="font-semibold" style={{ color: t.textPrimary }}>
          {renderPlainWithSyntax(token.slice(2, -2), t, `${key}-b`)}
        </strong>
      );
    } else if (m[3]) {
      nodes.push(<em key={key}>{renderPlainWithSyntax(token.slice(1, -1), t, `${key}-e`)}</em>);
    } else if (m[4]) {
      const close = token.indexOf('](');
      const label = token.slice(1, close);
      const href = token.slice(close + 2, -1);
      if (SAFE_HREF.test(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:opacity-80"
            style={{ color: t.blue }}
          >
            {label}
          </a>
        );
      } else {
        nodes.push(label);
      }
    }
    last = m.index + token.length;
  }
  if (last < text.length) {
    nodes.push(...renderPlainWithSyntax(text.slice(last), t, `${keyPrefix}-tail`));
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function MarkdownText({ text, t }: { text: string; t: HerdrThemeTokens }) {
  const blocks = useMemo(() => {
    type Block =
      | { kind: 'heading'; level: number; text: string }
      | { kind: 'list'; ordered: boolean; items: string[] }
      | { kind: 'quote'; lines: string[] }
      | { kind: 'rule' }
      | { kind: 'table'; header: string[]; rows: string[][] }
      | { kind: 'para'; lines: string[] };

    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const out: Block[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (heading) {
        out.push({ kind: 'heading', level: heading[1].length, text: heading[2].replace(/\s+#+\s*$/, '') });
        i++;
        continue;
      }

      if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
        out.push({ kind: 'rule' });
        i++;
        continue;
      }

      // GFM table: header row followed by a |---|---| separator row
      if (trimmed.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
        const header = splitTableRow(trimmed);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        out.push({ kind: 'table', header, rows });
        continue;
      }

      const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
      const ordered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
      if (bullet || ordered) {
        const isOrdered = Boolean(ordered);
        const items: string[] = [];
        while (i < lines.length) {
          const cur = lines[i].trim();
          const m = isOrdered ? /^\d+[.)]\s+(.*)$/.exec(cur) : /^[-*+]\s+(.*)$/.exec(cur);
          if (!m) break;
          items.push(m[1]);
          i++;
        }
        out.push({ kind: 'list', ordered: isOrdered, items });
        continue;
      }

      if (trimmed.startsWith('>')) {
        const quoted: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoted.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        out.push({ kind: 'quote', lines: quoted });
        continue;
      }

      const para: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!cur || /^(#{1,6})\s+/.test(cur) || /^[-*+]\s+/.test(cur) || /^\d+[.)]\s+/.test(cur) || cur.startsWith('>')) break;
        para.push(lines[i]);
        i++;
      }
      if (para.length === 0) {
        // Unrecognised single line (e.g. a lone '|'): consume it so the loop always advances
        para.push(lines[i]);
        i++;
      }
      out.push({ kind: 'para', lines: para });
    }
    return out;
  }, [text]);

  const headingSize = ['text-[length:calc(var(--niu-font-size)*1.2)]', 'text-[length:calc(var(--niu-font-size)*1.1)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]', 'text-[length:var(--niu-font-size)]'];

  return (
    <div className="space-y-2 text-[length:var(--niu-font-size)] leading-[1.6]" style={{ color: t.textPrimary }}>
      {blocks.map((b, bi) => {
        const k = `b${bi}`;
        if (b.kind === 'heading') {
          return (
            <div key={k} className={`font-bold ${headingSize[b.level - 1]} pt-1`} style={{ color: t.textPrimary }}>
              {renderInlineMarkdown(b.text, t, k)}
            </div>
          );
        }
        if (b.kind === 'rule') {
          return <hr key={k} style={{ borderColor: t.borderSubtle }} />;
        }
        if (b.kind === 'list') {
          const ListTag = b.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={k} className={`pl-5 space-y-0.5 ${b.ordered ? 'list-decimal' : 'list-disc'}`} style={{ color: t.textPrimary }}>
              {b.items.map((item, ii) => (
                <li key={ii}>{renderInlineMarkdown(item, t, `${k}-${ii}`)}</li>
              ))}
            </ListTag>
          );
        }
        if (b.kind === 'quote') {
          return (
            <blockquote key={k} className="px-3 py-1 whitespace-pre-wrap" style={{ borderLeft: `2px solid ${t.textMuted}`, color: t.textSecondary }}>
              {renderInlineMarkdown(b.lines.join('\n'), t, k)}
            </blockquote>
          );
        }
        if (b.kind === 'table') {
          return (
            <div key={k} className="overflow-x-auto rounded" style={{ border: `1px solid ${t.borderSubtle}` }}>
              <table className="w-full text-[length:var(--niu-font-size)] border-collapse">
                <thead>
                  <tr style={{ backgroundColor: t.bgChrome }}>
                    {b.header.map((h, hi) => (
                      <th key={hi} className="px-2 py-1 text-left font-semibold" style={{ color: t.textPrimary, borderBottom: `1px solid ${t.borderSubtle}` }}>
                        {renderInlineMarkdown(h, t, `${k}-h${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((row, ri) => (
                    <tr key={ri} style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-2 py-1 align-top" style={{ color: t.textSecondary }}>
                          {renderInlineMarkdown(cell, t, `${k}-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <div key={k} className="whitespace-pre-wrap break-words">
            {renderInlineMarkdown(b.lines.join('\n'), t, k)}
          </div>
        );
      })}
    </div>
  );
}

export function RichTerminalText({
  text,
  t,
  parseHc = true,
}: {
  text: string;
  t: HerdrThemeTokens;
  parseHc?: boolean;
}) {
  const segments = useMemo(() => parseRichSegments(text, parseHc), [text, parseHc]);
  if (segments.length === 0) return null;

  return (
    <div className="space-y-2">
      {segments.map((seg, i) => {
        if (seg.kind === 'hc') {
          if (seg.from) {
            return <AgentMessageCard key={i} from={seg.from} body={seg.body} t={t} />;
          }
          const parsedBlocked = parseBlockedNoticeBody(seg.body);
          if (parsedBlocked) {
            return (
              <BlockedNoticeCard
                key={i}
                notice={parsedBlocked}
                resolution={{ kind: 'resolved', label: 'Resolved' }}
                t={t}
              />
            );
          }
          return <SystemNoticeCard key={i} body={seg.body} t={t} />;
        }
        if (seg.kind === 'code') {
          if (seg.lang === 'diff' || seg.lang === 'patch') {
            const parsed = parseUnifiedDiffFiles(seg.code);
            if (parsed.length > 0) {
              return (
                <div key={i} className="space-y-2">
                  {parsed.map((d, j) => (
                    <InlineDiffBlock key={j} diff={d} t={t} showHeader />
                  ))}
                </div>
              );
            }
          }
          return <CopyableCodeBlock key={i} lang={seg.lang} code={seg.code} t={t} />;
        }
        return <MarkdownText key={i} text={seg.text} t={t} />;
      })}
    </div>
  );
}

function formatClockTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

// ============================================================================
// Transcript rows, laid out like the Claude Code TUI: commentary, thinking, tools
// ============================================================================

const HEADLINE_CHARS = 160;

/** One text line tall, so the icon sits level with the first line beside it. */
function Glyph({ children, color }: { children: React.ReactNode; color: string }) {
  return (
    <span aria-hidden className="shrink-0 w-4 h-[1.5em] flex items-center justify-center" style={{ color }}>
      {children}
    </span>
  );
}

/** Icon for a tool call, by what it does. */
function toolIcon(verb: string): typeof Terminal {
  if (verb === 'Bash') return Terminal;
  if (verb === 'Read') return FileCode2;
  if (verb === 'Write') return FilePlus2;
  if (verb === 'Update') return FilePenLine;
  if (verb === 'Search') return Search;
  if (verb === 'Agent') return Bot;
  if (verb.startsWith('Task')) return ListChecks;
  return Wrench;
}

/** What the call does (primary line) and the command or path behind it (secondary line). */
function describeCall(act: HerdrActivityItem, verb: string): { primary: string; secondary: string; isCommand?: boolean } {
  const arg = act.headArg ?? act.command ?? act.target ?? '';
  if (act.description) return { primary: act.description, secondary: arg };
  // No description: show the command itself rather than invent prose for it.
  if (verb === 'Bash') return { primary: arg.split('\n')[0].slice(0, HEADLINE_CHARS), secondary: '', isCommand: true };
  if (verb === 'Read' || verb === 'Write' || verb === 'Update') {
    const name = arg.split('/').pop() || arg;
    return { primary: `${verb} ${name}`, secondary: name === arg ? '' : arg };
  }
  if (verb === 'Search') {
    const m = /^pattern: "([\s\S]*?)"(?:, path: "([\s\S]*)")?$/.exec(arg);
    return m ? { primary: `Search for “${m[1]}”`, secondary: m[2] || '' } : { primary: verb, secondary: arg };
  }
  if (verb === 'Agent') return { primary: arg || verb, secondary: '' };
  if (verb === 'Tasks') return { primary: arg ? `Tasks: ${arg}` : verb, secondary: '' };
  if (verb.startsWith('Task')) return { primary: arg || verb, secondary: '' };
  return { primary: verb, secondary: arg === verb ? '' : arg };
}

function HerdrActivityRow({
  act,
  t,
}: {
  act: HerdrActivityItem;
  t: HerdrThemeTokens;
}) {
  const [userExpanded, setExpanded] = useState(false);
  const reveal = useContext(SearchRevealContext);
  const expanded =
    userExpanded ||
    Boolean(
      act.kind === 'thinking'
        ? reveal?.(act.detail)
        : act.kind === 'tool' &&
            reveal?.(
              act.headArg,
              act.command,
              act.resultSummary,
              act.outputFull || act.outputPreview,
              ...(act.diffs || (act.diff ? [act.diff] : [])).flatMap((d) => d.lines.map((l) => l.text))
            )
    );
  if (act.kind === 'text') {
    return (
      <div className="flex gap-2 py-1">
        <Glyph color={t.textPrimary}><MessageSquare className="w-3.5 h-3.5" /></Glyph>
        <div className="min-w-0 flex-1">
          <RichTerminalText text={act.detail || ''} t={t} />
        </div>
      </div>
    );
  }

  if (act.kind === 'thinking') {
    return (
      <button type="button" onClick={() => setExpanded((v) => !v)} className="w-full flex gap-2 text-left italic">
        <Glyph color={t.textSecondary}><Lightbulb className="w-3.5 h-3.5" /></Glyph>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words" style={{ color: t.textSecondary }}>
          {expanded ? act.detail : `Thinking… ${act.label}`}
        </span>
      </button>
    );
  }

  if (act.kind === 'status') {
    return (
      <div className="flex gap-2">
        <Glyph color={act.status === 'error' ? t.red : t.textSecondary}><Info className="w-3.5 h-3.5" /></Glyph>
        <span className="text-[length:var(--niu-font-size)]" style={{ color: t.textSecondary }}>{act.label}</span>
      </div>
    );
  }

  const verb = act.toolVerb || act.label || 'Run';
  const { primary, secondary, isCommand } = describeCall(act, verb);
  const Icon = toolIcon(verb);
  const failed = act.status === 'error';
  const running = act.status === 'running';
  const isChecklist = verb === 'Tasks';
  const raw = act.outputFull || act.outputPreview || '';
  const output = raw ? raw.split('\n') : [];
  const diffs = act.diffs || (act.diff ? [act.diff] : []);
  // With +N −N in the headline, "Updated x with…" would only repeat it.
  const summary = failed || act.diff ? undefined : act.resultSummary;
  // Results (summary, output, diffs) stay hidden until the row is clicked. A task list is the content itself.
  const shown = expanded || isChecklist ? output : [];
  const hidden = expanded ? Math.max(act.outputLineCount || 0, output.length) - shown.length : 0;
  const additions = diffs.reduce((n, d) => n + d.additions, 0);
  const removals = diffs.reduce((n, d) => n + d.removals, 0);
  const toggle = () => {
    // Don't collapse while the user is selecting text.
    if (!window.getSelection()?.toString()) setExpanded((v) => !v);
  };
  const line = expanded ? 'whitespace-pre-wrap break-words' : 'truncate';

  return (
    <div>
      <button type="button" aria-expanded={expanded} title={verb} onClick={toggle} className="w-full flex items-start gap-2 text-left cursor-pointer">
        <Glyph color={failed ? t.red : running ? t.blue : t.textSecondary}>
          {running ? <HerdrRingSpinner size={12} color={t.blue} strokeWidth={1.8} /> : <Icon className="w-3.5 h-3.5" />}
        </Glyph>
        <span className="block min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span
              className={`min-w-0 flex-1 ${isCommand ? `font-mono text-[length:var(--niu-font-size)] ${line}` : 'break-words'}`}
              style={{ color: t.textPrimary }}
            >
              {isCommand && expanded ? act.headArg ?? act.command : primary}
              {failed && <span style={{ color: t.red }}> · failed</span>}
            </span>
            {diffs.length > 0 && (
              <span className="shrink-0 font-mono text-[length:var(--niu-font-size)]">
                <span style={{ color: t.green }}>+{additions}</span> <span style={{ color: t.red }}>−{removals}</span>
              </span>
            )}
          </span>
          {secondary && (
            <span className={`block font-mono italic text-[length:var(--niu-font-size)] ${line}`} style={{ color: t.textSecondary }}>
              {secondary}
            </span>
          )}
        </span>
      </button>

      {((expanded && summary) || shown.length > 0 || hidden > 0) && (
        <div className="flex gap-2 font-mono text-[length:var(--niu-font-size)] cursor-pointer" onClick={toggle}>
          <span className="w-4 shrink-0 flex justify-center">
            <span className="w-0.5 self-stretch" style={{ backgroundColor: failed ? t.red : t.borderSubtle }} />
          </span>
          <div className="min-w-0 flex-1" style={{ color: failed ? t.red : t.textSecondary }}>
            {expanded && summary && <div>{summary}</div>}
            {shown.length > 0 && (
              <pre className="font-mono whitespace-pre-wrap break-words">
                {(failed ? 'Error: ' : '') + shown.join('\n')}
              </pre>
            )}
            {hidden > 0 && <div>… +{hidden} lines</div>}
          </div>
        </div>
      )}

      {expanded && diffs.map((d, i) => (
        <div key={`${d.filePath}-${i}`} className="pl-6">
          {act.diffs && (
            <div className="font-mono text-[length:var(--niu-font-size)]" style={{ color: t.textSecondary }}>
              {d.filePath} <span style={{ color: t.green }}>+{d.additions}</span>{' '}
              <span style={{ color: t.red }}>−{d.removals}</span>
            </div>
          )}
          <InlineDiffBlock diff={d} t={t} compact plain />
        </div>
      ))}
    </div>
  );
}

const COLLAPSED_GROUP_VERBS: Record<string, [string, string, string]> = {
  Bash: ['Ran', 'shell command', 'shell commands'],
  Read: ['Read', 'file', 'files'],
  Search: ['Searched for', 'pattern', 'patterns'],
};

/** Finished calls that only looked or ran; edits, agents and task lists stay visible. */
function isFoldable(a: HerdrActivityItem): boolean {
  if (a.kind !== 'tool' || a.status === 'running' || a.status === 'error' || a.diff || a.diffs) return false;
  return a.toolVerb !== 'Agent' && a.toolVerb !== 'Tasks' && a.toolVerb !== 'Update' && a.toolVerb !== 'Write';
}

/** Splits a turn into single rows and folded stretches of calls (with any thinking between them). */
function groupActivities(acts: HerdrActivityItem[]): HerdrActivityItem[][] {
  const groups: HerdrActivityItem[][] = [];
  let open: HerdrActivityItem[] | null = null;
  for (const a of acts) {
    if (isFoldable(a)) {
      if (!open) groups.push((open = []));
      open.push(a);
    } else if (a.kind === 'thinking' && open) {
      open.push(a);
    } else {
      open = null;
      groups.push([a]);
    }
  }
  return groups;
}

function HerdrToolGroup({
  items,
  showAll,
  t,
}: {
  items: HerdrActivityItem[];
  showAll: boolean;
  t: HerdrThemeTokens;
}) {
  const [open, setOpen] = useState(false);
  const reveal = useContext(SearchRevealContext);
  const counts = new Map<string, number>();
  for (const a of items) {
    if (a.kind !== 'tool') continue;
    const verb = a.toolVerb && COLLAPSED_GROUP_VERBS[a.toolVerb] ? a.toolVerb : '';
    counts.set(verb, (counts.get(verb) || 0) + 1);
  }
  const summary = [...counts]
    .map(([verb, n], i) => {
      const [action, one, many] = COLLAPSED_GROUP_VERBS[verb] || ['Used', 'tool', 'tools'];
      return `${i ? action.toLowerCase() : action} ${n} ${n === 1 ? one : many}`;
    })
    .join(', ');
  const expanded =
    open ||
    showAll ||
    Boolean(
      reveal &&
        items.some((a) =>
          a.kind === 'thinking'
            ? reveal(a.detail)
            : reveal(a.headArg, a.command, a.target, a.label, a.resultSummary, a.outputFull || a.outputPreview)
        )
    );

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setOpen((v) => !v)}
        className="flex items-start gap-2 text-left text-[length:var(--niu-font-size)] hover:opacity-80"
        style={{ color: t.textSecondary }}
      >
        <Glyph color={t.textSecondary}>{expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}</Glyph>
        <span>{summary}</span>
      </button>
      {expanded && items.map((a) => <HerdrActivityRow key={a.id} act={a} t={t} />)}
    </div>
  );
}

const SPINNER_GLYPHS = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];

/** The TUI's live status line. */
function HerdrSpinnerLine({ startedAt, tokens, t }: { startedAt?: number; tokens?: number; t: HerdrThemeTokens }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setFrame((n) => n + 1), 150);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = startedAt ? formatDurationShort(Math.max(0, Date.now() - startedAt)) : '';
  const count = tokens ? `↓ ${tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens` : '';
  const meta = [elapsed, count].filter(Boolean).join(' · ');

  return (
    <div data-search-skip className="flex items-center gap-2 font-mono" style={{ color: t.blue }}>
      <span className="w-4 flex justify-center shrink-0">{SPINNER_GLYPHS[frame % SPINNER_GLYPHS.length]}</span>
      <span>Working...</span>
      {meta && <span style={{ color: t.textMuted }}>({meta})</span>}
    </div>
  );
}

// ============================================================================
// Collapsible Niu Worker Handoff Card (Started / Update / Task from coordinator)
// ============================================================================

export function NiuWorkerCard({
  provider,
  model,
  prefix,
  targetLabel,
  timestamp,
  body,
  defaultExpanded = false,
  onJump,
  t,
}: {
  provider?: string;
  model?: string;
  prefix: string;
  targetLabel: string;
  timestamp?: number;
  body?: string;
  defaultExpanded?: boolean;
  onJump?: () => void;
  t: HerdrThemeTokens;
}) {
  const [userExpanded, setExpanded] = useState(defaultExpanded);
  const reveal = useContext(SearchRevealContext);
  const expanded = userExpanded || Boolean(reveal?.(body));
  const canExpand = Boolean(body && body.trim());
  const timeStr = formatClockTime(timestamp);

  return (
    <div
      className="rounded-xl overflow-hidden transition-colors"
      style={{
        backgroundColor: t.bgElevated,
        border: `1px solid ${t.borderSubtle}`,
      }}
    >
      <div
        className={`px-3.5 py-2.5 flex items-center justify-between gap-2 text-[length:var(--niu-font-size)] ${
          canExpand ? 'cursor-pointer select-none' : ''
        }`}
        onClick={() => canExpand && setExpanded((v) => !v)}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ProviderIcon provider={provider} model={model} size={15} t={t} />
          <span className="shrink-0" style={{ color: t.textSecondary }}>
            {prefix}
          </span>
          {onJump ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onJump();
              }}
              className="inline-flex items-center gap-1 font-semibold truncate hover:underline"
              style={{ color: t.textPrimary }}
            >
              <span className="truncate">{targetLabel}</span>
              <ArrowUpRight className="w-3.5 h-3.5 shrink-0" style={{ color: t.textMuted }} />
            </button>
          ) : (
            <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
              {targetLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 text-[length:var(--niu-font-size)]" style={{ color: t.textMuted }}>
          {timeStr && <span>{timeStr}</span>}
          {canExpand && (expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />)}
        </div>
      </div>

      {expanded && body && (
        <div
          className="px-3.5 pb-3 pt-1 text-[length:var(--niu-font-size)] leading-relaxed"
          style={{ color: t.textPrimary, borderTop: `1px solid ${t.borderSubtle}` }}
        >
          <RichTerminalText text={body} t={t} />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Niu-Style Run Execution Block
// ============================================================================

export function HerdrRunBlock({
  status,
  startedAt,
  finishedAt,
  durationMs,
  activities = [],
  text,
  outputTokens,
  nowTick,
  waitingFor,
  agentState,
  onJumpToWorker,
  t,
}: {
  status?: 'running' | 'done' | 'error';
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  activities?: HerdrActivityItem[];
  text?: string;
  outputTokens?: number;
  nowTick: number;
  /** What the latest turn is still waiting on, e.g. a sub-agent. */
  waitingFor?: string;
  /** Set on the latest turn only: the live agent's state, which can be ahead of the transcript. */
  agentState?: string;
  onJumpToWorker?: (herdrId: string) => void;
  t: HerdrThemeTokens;
}) {
  const isRunning = status === 'running';
  const toolActivities = activities.filter((a) => a.kind !== 'worker');
  const workerActivities = activities.filter((a) => a.kind === 'worker');

  const [showAll, setShowAll] = useState(false);

  const elapsedMs = isRunning
    ? Math.max(0, nowTick - (startedAt || nowTick))
    : durationMs ?? Math.max(0, (finishedAt || startedAt || 0) - (startedAt || 0));
  const rows = toolActivities.map((a) =>
    !isRunning && a.status === 'running' ? { ...a, status: status === 'error' ? ('error' as const) : ('done' as const) } : a
  );
  const doneAt = formatClockTime(finishedAt);

  return (
    <div className="space-y-3 text-[length:var(--niu-font-size)] leading-[1.5]">
      {/* Commentary, thinking and tool calls in order; calls fold once the turn has its result */}
      {rows.length > 0 && (
        <div className="space-y-3">
          {/* A lone call stays a row, so its description isn't hidden behind "Ran 1 shell command". */}
          {(isRunning ? rows.map((a) => [a]) : groupActivities(rows)).map((group) =>
            !isRunning && group.filter(isFoldable).length >= 2 ? (
              <HerdrToolGroup key={group[0].id} items={group} showAll={showAll} t={t} />
            ) : (
              group.map((a) => <HerdrActivityRow key={a.id} act={a} t={t} />)
            )
          )}
        </div>
      )}

      {/* Spawned worker cards */}
      {workerActivities.length > 0 && (
        <div className="space-y-2">
          {workerActivities.map((w) => (
            <NiuWorkerCard
              key={w.id}
              provider={w.provider}
              prefix={w.label || 'Started worker'}
              targetLabel={w.target || w.herdrId || 'worker'}
              timestamp={w.startedAt}
              body={w.detail}
              onJump={w.herdrId && onJumpToWorker ? () => onJumpToWorker(w.herdrId!) : undefined}
              t={t}
            />
          ))}
        </div>
      )}

      {/* Response of runs without ordered commentary */}
      {text && !toolActivities.some((a) => a.kind === 'text') && (
        <div className="flex gap-2">
          <Glyph color={t.textPrimary}><MessageSquare className="w-3.5 h-3.5" /></Glyph>
          <div className="min-w-0 flex-1">
            <RichTerminalText text={text} t={t} />
          </div>
        </div>
      )}

      {isRunning && agentState !== 'blocked' ? (
        <HerdrSpinnerLine startedAt={startedAt} tokens={outputTokens} t={t} />
      ) : (
        <>
          {elapsedMs > 0 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="flex items-center gap-2 text-[length:var(--niu-font-size)] hover:opacity-80"
              style={{ color: status === 'error' ? t.red : t.textSecondary }}
              title={showAll ? 'Fold tool calls' : 'Show all tool calls'}
            >
              <span className="w-4 flex justify-center">✻</span>
              <span>
                {status === 'error' ? 'Failed after' : 'Worked for'} {formatDurationShort(elapsedMs)}
                {doneAt && ` · done ${doneAt}`}
              </span>
            </button>
          )}
          {agentState === 'blocked' ? (
            <div className="flex items-center gap-2 font-medium" style={{ color: t.yellow }}>
              <HerdrRingSpinner size={13} color={t.yellow} strokeWidth={1.8} />
              <span>Waiting for your input...</span>
            </div>
          ) : waitingFor ? (
            <div className="flex items-center gap-2 font-medium" style={{ color: t.yellow }}>
              <HerdrRingSpinner size={13} color={t.yellow} strokeWidth={1.8} />
              <span className="truncate">Waiting for {waitingFor}...</span>
            </div>
          ) : agentState === 'working' ? (
            <HerdrSpinnerLine t={t} />
          ) : agentState && status === 'done' ? (
            <div className="flex items-center gap-2 font-medium" style={{ color: t.green }}>
              <CheckCircle2 className="w-4 h-3.5 shrink-0" />
              <span>Done.</span>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// ============================================================================
// Niu-Style Pane Transcript Stream (Prompt Bubble + Runs + Worker Cards)
// ============================================================================

export interface NiuTranscriptBlock {
  id: string;
  kind: 'prompt' | 'tool' | 'hc-report' | 'text' | 'approval' | 'run';
  runId?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  status?: 'running' | 'done' | 'error';
  activities?: HerdrActivityItem[];
  workerName?: string;
  workerProvider?: string;
  workerModel?: string;
  workerHerdrId?: string;
  createdAt?: number;
  herdrId?: string;
  pendingMessage?: string;
  resolved?: 'approved' | 'denied';
  from?: string;
  text?: string;
  outputTokens?: number;
  pendingTasks?: string[];
}

export interface NiuTranscriptActions {
  openSearch: () => void;
}

export function NiuTranscriptStream({
  actionsRef,
  onSendSelectionToPrompt,
  blocks,
  isWorker,
  coordinatorTitle,
  coordinatorProvider,
  coordinatorModel,
  coordinatorHerdrId,
  agentSummary,
  agentStatus,
  waitingForSubagent = false,
  agents,
  activeBlockedPrompts,
  blockedResolutionsByHerdrId,
  nowTick,
  onJumpToAgent,
  onApproveBlock,
  t,
}: {
  /** Lets the pane title bar open the search. */
  actionsRef?: React.Ref<NiuTranscriptActions>;
  onSendSelectionToPrompt?: (text: string) => void;
  blocks: NiuTranscriptBlock[];
  isWorker: boolean;
  coordinatorTitle?: string;
  coordinatorProvider?: string;
  coordinatorModel?: string;
  coordinatorHerdrId?: string;
  agentSummary?: string;
  agentStatus?: string;
  waitingForSubagent?: boolean;
  agents?: HerdrAgentBrief[];
  activeBlockedPrompts?: Array<{ herdrId: string }>;
  blockedResolutionsByHerdrId?: Record<string, BlockedResolutionRecord[]>;
  nowTick: number;
  onJumpToAgent?: (herdrId: string) => void;
  onApproveBlock?: (block: NiuTranscriptBlock, decision: 'approved' | 'denied') => void;
  t: HerdrThemeTokens;
}) {
  const agentsById = useMemo(() => {
    const map = new Map<string, HerdrAgentBrief>();
    for (const a of agents || []) {
      map.set(a.herdr_id, a);
    }
    return map;
  }, [agents]);
  // "Done." and "Waiting for" belong to the latest turn only; a newer prompt supersedes it.
  const latestRunId = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i].kind === 'prompt') return null;
      if (blocks[i].kind === 'run' && !blocks[i].workerHerdrId) return blocks[i].id;
    }
    return null;
  }, [blocks]);
  const waitingLabel = (b: NiuTranscriptBlock): string | undefined => {
    if (b.id !== latestRunId) return undefined;
    if (waitingForSubagent && !isWorker) {
      const names = (agents || [])
        .filter((a) => (a.status === 'working' || a.status === 'blocked') && a.role !== 'orchestrator')
        .map((a) => a.name || a.herdr_id);
      return names.join(', ') || 'sub-agent';
    }
    return b.pendingTasks?.join(', ') || undefined;
  };
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // A search match is on screen: landing near the bottom must not resume following new messages.
  const holdMatchRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; selected: string } | null>(null);

  const search = useTranscriptSearch(scrollRef, contentRef, () => {
    holdMatchRef.current = true;
    stickToBottomRef.current = false;
  });

  const selectedText = (): string => {
    const selection = window.getSelection();
    const content = contentRef.current;
    if (!selection || selection.isCollapsed || !content) return '';
    const inside = content.contains(selection.anchorNode) || content.contains(selection.focusNode);
    return inside ? selection.toString().trim() : '';
  };

  const openSearch = () => {
    const selected = selectedText();
    search.openWith(selected.includes('\n') ? '' : selected);
    // Deferred so the context menu and pane activation settle first.
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 60);
  };
  useImperativeHandle(actionsRef, () => ({ openSearch }));

  const closeSearch = () => {
    search.close();
    holdMatchRef.current = false;
    // Measured after unfolded content has collapsed again.
    window.requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      const bottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
      stickToBottomRef.current = bottom;
      setAtBottom(bottom);
    });
  };

  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    holdMatchRef.current = false;
    stickToBottomRef.current = true;
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
  };

  // Alt+/ from anywhere but a terminal or another text field (the message prompt counts as ours).
  const keysRef = useRef({ open: search.open, openSearch, closeSearch });
  keysRef.current = { open: search.open, openSearch, closeSearch };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !scrollRef.current?.offsetHeight) return;
      const target = e.target as HTMLElement | null;
      if (e.key === 'Escape' && keysRef.current.open && target === document.body) {
        keysRef.current.closeSearch();
        return;
      }
      if (!isSearchHotkey(e)) return;
      const field = target?.closest('input, textarea, select, [contenteditable="true"], .xterm');
      if (field && !field.matches('[data-hc-prompt="true"]')) return;
      e.preventDefault();
      keysRef.current.openSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const contextMenuGroups = (): TerminalContextMenuGroup[] => {
    const selected = ctxMenu?.selected ?? '';
    const url = /https?:\/\/[^\s'"`<>)]+/i.exec(selected)?.[0];
    const path = url ? undefined : /(?:\.{0,2}\/|~\/)[\w./-]+(?::\d+(?::\d+)?)?/.exec(selected)?.[0];
    const icon = 'w-3.5 h-3.5';
    return [
      {
        id: 'clipboard',
        items: [
          {
            id: 'copy',
            label: 'Copy',
            icon: <Copy className={icon} />,
            shortcut: 'Ctrl+C',
            disabled: !selected,
            onSelect: () => copyTextToClipboard(selected),
          },
          ...(url || path
            ? [
                {
                  id: 'copy-extracted',
                  label: url ? 'Copy URL' : 'Copy Path',
                  icon: url ? <Link2 className={icon} /> : <FileCode2 className={icon} />,
                  onSelect: () => copyTextToClipboard((url || path)!),
                },
              ]
            : []),
          { id: 'find', label: 'Find…', icon: <Search className={icon} />, shortcut: 'Alt+/', onSelect: openSearch },
          {
            id: 'select-all',
            label: 'Select All',
            icon: <TextSelect className={icon} />,
            onSelect: () => {
              if (contentRef.current) window.getSelection()?.selectAllChildren(contentRef.current);
            },
          },
        ],
      },
      {
        id: 'transcript',
        items: [
          ...(selected && onSendSelectionToPrompt
            ? [
                {
                  id: 'send-to-prompt',
                  label: 'Send Selection to Prompt',
                  icon: <MessageSquarePlus className={icon} />,
                  accentColor: 'var(--niu-cyan, #56b6c2)',
                  onSelect: () => onSendSelectionToPrompt(selected),
                },
              ]
            : []),
          {
            id: 'scroll-bottom',
            label: 'Scroll to Bottom',
            icon: <ArrowDownToLine className={icon} />,
            dot: !atBottom,
            onSelect: jumpToBottom,
          },
          {
            id: 'copy-transcript',
            label: 'Copy Transcript',
            icon: <Copy className={icon} />,
            onSelect: () => copyTextToClipboard(contentRef.current?.innerText.trim() ?? ''),
          },
        ],
      },
    ];
  };

  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;

    let rafId: number | null = null;
    let userScrollIntentUntil = 0;
    let pointerScrolling = false;

    const markUserScrollIntent = (durationMs = 300) => {
      userScrollIntentUntil = Math.max(userScrollIntentUntil, performance.now() + durationMs);
    };
    const isUserScrollActive = () => pointerScrolling || performance.now() < userScrollIntentUntil;
    const isAtBottom = () => el.scrollTop + el.clientHeight >= el.scrollHeight - 24;

    const scrollToBottom = () => {
      if (!stickToBottomRef.current) return;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!stickToBottomRef.current) return;
        el.scrollTop = el.scrollHeight;
      });
    };

    const onScroll = () => {
      setAtBottom(isAtBottom());
      if (isAtBottom() && (!holdMatchRef.current || isUserScrollActive())) {
        holdMatchRef.current = false;
        stickToBottomRef.current = true;
      } else if (!isAtBottom() && isUserScrollActive()) {
        stickToBottomRef.current = false;
      }
    };
    const onWheel = () => markUserScrollIntent(300);
    const onTouch = () => markUserScrollIntent(500);
    const onPointerDown = () => {
      pointerScrolling = true;
    };
    const onWindowPointerUp = () => {
      if (!pointerScrolling) return;
      pointerScrolling = false;
      markUserScrollIntent(250);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'PageUp' ||
        e.key === 'PageDown' ||
        e.key === 'Home' ||
        e.key === 'End' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown'
      ) {
        markUserScrollIntent(300);
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouch, { passive: true });
    el.addEventListener('touchmove', onTouch, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    window.addEventListener('pointercancel', onWindowPointerUp, { passive: true });

    const ro = new ResizeObserver(() => {
      scrollToBottom();
      // Content can grow or fold without a scroll event.
      if (!stickToBottomRef.current) setAtBottom(isAtBottom());
    });
    ro.observe(content);
    ro.observe(el);

    // Initial jump to bottom when switching into Stream view.
    scrollToBottom();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouch);
      el.removeEventListener('touchmove', onTouch);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      if (stickToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [blocks]);

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
    <div
      ref={scrollRef}
      className="flex-1 min-h-0 overflow-y-auto px-5 py-4"
      onContextMenu={(e) => {
        // Links and text fields keep the browser's menu, as does Shift+Right-Click.
        if (e.shiftKey || (e.target as HTMLElement).closest('a[href], input, textarea, [contenteditable="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        setCtxMenu({ x: e.clientX, y: e.clientY, selected: selectedText() });
      }}
    >
      <SearchRevealContext.Provider value={search.reveal}>
      <div ref={contentRef} className="space-y-4">
      {isWorker && coordinatorTitle && (
        <NiuWorkerCard
          provider={coordinatorProvider}
          model={coordinatorModel}
          prefix="Task from coordinator"
          targetLabel={coordinatorTitle}
          body={agentSummary}
          onJump={coordinatorHerdrId && onJumpToAgent ? () => onJumpToAgent(coordinatorHerdrId) : undefined}
          t={t}
        />
      )}

      {blocks.length === 0 && !isWorker && (
        <div className="h-full flex flex-col items-center justify-center text-center py-12 space-y-2">
          <div className="text-[length:var(--niu-font-size)] font-medium" style={{ color: t.textSecondary }}>
            Ready for instructions
          </div>
          <div className="text-[length:var(--niu-font-size)] max-w-sm" style={{ color: t.textMuted }}>
            Ask anything below, type <span className="font-mono">/</span> for skills, or open{' '}
            <span className="font-mono">TUI</span> in the tab bar to view live agent terminals.
          </div>
        </div>
      )}

      {blocks.length === 0 && isWorker && agentStatus === 'working' && (
        <div className="flex items-center gap-2 text-[length:var(--niu-font-size)]" style={{ color: t.blue }}>
          <HerdrRingSpinner size={13} color={t.blue} strokeWidth={1.8} />
          <span>Working...</span>
        </div>
      )}

      {blocks.map((b, blockIndex) => {
        if (b.kind === 'prompt') {
          const items = splitPromptTurnItems(b.text || '');
          if (items.length === 0) return null;
          return (
            <div key={b.id} className="space-y-2">
              {items.map((item, idx) => {
                if (item.kind === 'user-prompt') {
                  return (
                    <div key={idx} className="flex justify-end">
                      <div
                        className="max-w-[82%] rounded-xl px-4 py-3 text-[length:var(--niu-font-size)] leading-relaxed break-words"
                        style={{
                          backgroundColor: t.bgElevated,
                          border: `1px solid ${t.borderSubtle}`,
                          color: t.textPrimary,
                        }}
                      >
                        <RichTerminalText text={item.text} t={t} parseHc={false} />
                      </div>
                    </div>
                  );
                }
                if (item.kind === 'agent-message') {
                  return (
                    <AgentMessageCard
                      key={idx}
                      from={item.from}
                      body={item.body}
                      agent={agentsById.get(item.from)}
                      onJumpToAgent={onJumpToAgent}
                      t={t}
                    />
                  );
                }
                if (item.kind === 'blocked-notice') {
                  const resolution = resolveBlockedNoticeState({
                    targetHerdrId: item.notice.targetHerdrId,
                    reason: item.notice.reason,
                    blockIndex,
                    segmentIndex: idx,
                    blocks,
                    activeBlockedPrompts,
                    agentsById,
                    resolutionsByHerdrId: blockedResolutionsByHerdrId,
                  });
                  return (
                    <BlockedNoticeCard
                      key={idx}
                      notice={item.notice}
                      agent={agentsById.get(item.notice.targetHerdrId)}
                      resolution={resolution}
                      onJumpToAgent={onJumpToAgent}
                      t={t}
                    />
                  );
                }
                return <SystemNoticeCard key={idx} body={item.body} t={t} />;
              })}
            </div>
          );
        }

        if (b.kind === 'hc-report') {
          return (
            <NiuWorkerCard
              key={b.id}
              provider={b.workerProvider}
              prefix="Update from worker"
              targetLabel={b.workerName || b.workerHerdrId || b.from || 'worker'}
              timestamp={b.createdAt}
              body={b.text}
              defaultExpanded={Boolean(b.text)}
              onJump={b.workerHerdrId && onJumpToAgent ? () => onJumpToAgent(b.workerHerdrId!) : undefined}
              t={t}
            />
          );
        }

        if (b.kind === 'approval') {
          return (
            <div
              key={b.id}
              className="rounded-xl p-3.5 flex items-center justify-between gap-3 text-[length:var(--niu-font-size)]"
              style={{
                backgroundColor: 'rgba(229, 169, 60, 0.08)',
                border: `1px solid ${t.yellow}44`,
              }}
            >
              <span style={{ color: t.textPrimary }}>{b.text || 'Permission required'}</span>
              {b.resolved ? (
                <span className="font-mono text-[length:calc(var(--niu-font-size)*0.9)]" style={{ color: b.resolved === 'approved' ? t.green : t.red }}>
                  {b.resolved}
                </span>
              ) : (
                onApproveBlock && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onApproveBlock(b, 'approved')}
                      className="px-2.5 py-1 rounded-md text-[length:var(--niu-font-size)] font-medium"
                      style={{ backgroundColor: `${t.green}22`, color: t.green, border: `1px solid ${t.green}55` }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => onApproveBlock(b, 'denied')}
                      className="px-2.5 py-1 rounded-md text-[length:var(--niu-font-size)]"
                      style={{ backgroundColor: `${t.red}1a`, color: t.red, border: `1px solid ${t.red}44` }}
                    >
                      Deny
                    </button>
                  </div>
                )
              )}
            </div>
          );
        }

        if (b.kind === 'run') {
          if (b.workerHerdrId) {
            const wMeta = getProviderMeta(b.workerProvider, t, b.workerModel, b.workerName);
            const isRunning = b.status === 'running';
            return (
              <div
                key={b.id}
                className="rounded-xl overflow-hidden"
                style={{
                  backgroundColor: t.bgChrome,
                  border: `1px solid ${isRunning ? `${wMeta.accent}66` : t.borderSubtle}`,
                }}
              >
                <div
                  className="px-3.5 py-2 flex items-center justify-between gap-2 text-[length:var(--niu-font-size)]"
                  style={{
                    backgroundColor: t.bgElevated,
                    borderBottom: `1px solid ${t.borderSubtle}`,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <ProviderIcon provider={b.workerProvider} model={b.workerModel} role={b.workerName} size={13} t={t} />
                    <span className="font-semibold truncate" style={{ color: t.textPrimary }}>
                      {b.workerName || b.workerHerdrId}
                    </span>
                    <span
                      className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono px-1.5 py-0.5 rounded shrink-0"
                      style={{ backgroundColor: t.bgMain, color: t.cyan }}
                    >
                      {b.workerHerdrId}
                    </span>
                    {b.workerProvider && (
                      <span className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono truncate" style={{ color: wMeta.accent }}>
                        {b.workerProvider}{b.workerModel ? `/${b.workerModel}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="text-[length:calc(var(--niu-font-size)*0.9)] font-mono px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: isRunning ? `${t.blue}22` : b.status === 'error' ? `${t.red}22` : `${t.green}22`,
                        color: isRunning ? t.blue : b.status === 'error' ? t.red : t.green,
                      }}
                    >
                      {isRunning ? 'working' : b.status || 'done'}
                    </span>
                    {onJumpToAgent && (
                      <button
                        type="button"
                        onClick={() => onJumpToAgent(b.workerHerdrId!)}
                        className="px-1.5 py-0.5 rounded font-mono text-[length:calc(var(--niu-font-size)*0.9)] hover:opacity-85"
                        style={{ backgroundColor: t.bgMain, color: t.cyan, border: `1px solid ${t.borderSubtle}` }}
                        title={`Open ${b.workerHerdrId} in PTY View 1`}
                      >
                        PTY ↗
                      </button>
                    )}
                  </div>
                </div>
                <div className="p-3.5">
                  <HerdrRunBlock
                    status={b.status}
                    startedAt={b.startedAt}
                    finishedAt={b.finishedAt}
                    durationMs={b.durationMs}
                    activities={b.activities}
                    text={b.text}
                    outputTokens={b.outputTokens}
                    nowTick={nowTick}
                    onJumpToWorker={onJumpToAgent}
                    t={t}
                  />
                </div>
              </div>
            );
          }
          return (
            <HerdrRunBlock
              key={b.id}
              status={b.status}
              startedAt={b.startedAt}
              finishedAt={b.finishedAt}
              durationMs={b.durationMs}
              activities={b.activities}
              text={b.text}
              outputTokens={b.outputTokens}
              nowTick={nowTick}
              waitingFor={waitingLabel(b)}
              agentState={b.id === latestRunId ? agentStatus || 'idle' : undefined}
              onJumpToWorker={onJumpToAgent}
              t={t}
            />
          );
        }

        if (b.text) {
          return <RichTerminalText key={b.id} text={b.text} t={t} />;
        }

        return null;
      })}
      </div>
      </SearchRevealContext.Provider>
    </div>
      {search.open && (
        <>
          <style>{transcriptHighlightCss(isLightTheme(t))}</style>
          <TerminalSearchBar
            inputRef={searchInputRef}
            label="Find in transcript"
            query={search.query}
            results={search.results}
            caseSensitive={search.caseSensitive}
            screenOnly={false}
            limit={TRANSCRIPT_SEARCH_LIMIT}
            background={t.bgPty}
            foreground={t.textPrimary}
            onQueryChange={search.setQuery}
            onToggleCase={() => {
              search.toggleCase();
              searchInputRef.current?.focus();
            }}
            onOlder={search.older}
            onNewer={search.newer}
            onClose={closeSearch}
          />
        </>
      )}
      {ctxMenu && (
        <TerminalContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          ariaLabel="Transcript context menu"
          groups={contextMenuGroups()}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {!atBottom && (
        <button
          type="button"
          onClick={jumpToBottom}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[length:var(--niu-font-size)] shadow-lg hover:opacity-90"
          style={{ backgroundColor: t.bgElevated, border: `1px solid ${t.border}`, color: t.textPrimary }}
        >
          <ChevronDown className="w-3.5 h-3.5" />
          Jump to bottom
        </button>
      )}
    </div>
  );
}

// ============================================================================
// Collapsible Live Session Diff Drawer (inside Chat Window)
// ============================================================================

export function LiveSessionDiffDrawer({
  diffText,
  loading,
  onRefresh,
  onOpenFullDiff,
  onClose,
  t,
}: {
  diffText: string;
  loading: boolean;
  onRefresh: () => void;
  onOpenFullDiff: () => void;
  onClose: () => void;
  t: HerdrThemeTokens;
}) {
  const files = useMemo(() => parseUnifiedDiffFiles(diffText), [diffText]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  const visibleFiles = selectedFile ? files.filter((f) => f.filePath === selectedFile) : files;

  return (
    <div
      className="shrink-0 max-h-[42%] flex flex-col font-mono text-[length:var(--niu-font-size)]"
      style={{
        backgroundColor: t.bgChrome,
        borderBottom: `1px solid ${t.border}`,
      }}
    >
      <div
        className="px-4 py-1.5 flex items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: t.bgMain, borderBottom: `1px solid ${t.borderSubtle}` }}
      >
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
          <FileDiff className="w-3.5 h-3.5 shrink-0" style={{ color: t.cyan }} />
          <span className="text-[length:calc(var(--niu-font-size)*0.9)] font-semibold shrink-0" style={{ color: t.textPrimary }}>
            Working Tree Diff ({files.length} {files.length === 1 ? 'file' : 'files'})
          </span>
          {files.length > 1 && (
            <div className="flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                className="px-1.5 py-0.5 rounded text-[length:calc(var(--niu-font-size)*0.9)] shrink-0"
                style={{
                  backgroundColor: !selectedFile ? `${t.cyan}22` : 'transparent',
                  color: !selectedFile ? t.cyan : t.textMuted,
                }}
              >
                All
              </button>
              {files.map((f) => {
                const active = selectedFile === f.filePath;
                const shortName = f.filePath.split('/').pop() || f.filePath;
                return (
                  <button
                    key={f.filePath}
                    type="button"
                    onClick={() => setSelectedFile(active ? null : f.filePath)}
                    className="px-1.5 py-0.5 rounded text-[length:calc(var(--niu-font-size)*0.9)] shrink-0 flex items-center gap-1"
                    style={{
                      backgroundColor: active ? `${t.blue}22` : t.bgElevated,
                      color: active ? t.textPrimary : t.textSecondary,
                    }}
                    title={f.filePath}
                  >
                    <span>{shortName}</span>
                    <span style={{ color: t.green }}>+{f.additions}</span>
                    <span style={{ color: t.red }}>-{f.removals}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="px-2 py-0.5 rounded text-[length:calc(var(--niu-font-size)*0.9)] flex items-center gap-1 hover:opacity-80"
            style={{ backgroundColor: t.bgElevated, color: t.cyan }}
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onOpenFullDiff}
            className="px-2 py-0.5 rounded text-[length:calc(var(--niu-font-size)*0.9)] hover:opacity-80"
            style={{ backgroundColor: t.bgElevated, color: t.textSecondary }}
          >
            Full View
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 rounded hover:opacity-80"
            style={{ color: t.textMuted }}
            title="Close diff drawer"
            aria-label="Close diff drawer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5" style={{ backgroundColor: t.bgPty }}>
        {loading && files.length === 0 ? (
          <div className="flex items-center gap-2 text-[length:var(--niu-font-size)]" style={{ color: t.textMuted }}>
            <HerdrRingSpinner size={12} color={t.cyan} />
            <span>Loading git diff…</span>
          </div>
        ) : visibleFiles.length === 0 ? (
          <div className="text-[length:var(--niu-font-size)]" style={{ color: t.textMuted }}>
            (working tree clean — no uncommitted changes)
          </div>
        ) : (
          visibleFiles.map((fileDiff) => (
            <InlineDiffBlock key={fileDiff.filePath} diff={fileDiff} t={t} showHeader />
          ))
        )}
      </div>
    </div>
  );
}
