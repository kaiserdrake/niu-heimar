import { buildMcpLaunch, type McpLaunch, type McpLaunchManager } from './mcp/launch.js';
import type { WorktreePolicy } from './worktreePolicy.js';
import { resolveMcpName, vaultBuiltin } from './mcp/builtins.js';
import { compactImages, imageMarkdown, toolImages, type SaveImage } from './traceImages.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseBlockedTerminalPrompt } from './promptParse.js';
import { promisify } from 'node:util';
import { expandHome } from './db.js';
import type { AgentRunRecord, DomainName, McpServerConfig, SkillRecord, AgentStatus, PermissionMode, ProviderId, RunActivityDiff, RunActivityDiffLine, RunActivityItem } from './types.js';
import { domainArgv, domainEnv, isMcpAllowedInDomain } from './guard.js';
import { codexApprovalPrompt } from './codexPrompt.js';

const execFileAsync = promisify(execFile);

export interface HcTerminalStatus {
  state: 'idle' | 'working' | 'done' | 'blocked' | 'error' | string;
  msg?: string;
  title?: string;
  app?: string;
  kind?: string | null;
  progress?: number | null;
}

export interface HcTerminalInfo {
  address: string;
  /** The agent CLI hc recognised in the terminal; only in `hc ls`. */
  agent?: string | null;
  name?: string | null;
  parent?: string | null;
  labels: Record<string, string>;
  argv: string[];
  cwd: string;
  state: 'live' | 'finished' | string;
  status?: HcTerminalStatus | null;
  status_ms?: number | null;
  title?: string;
  exit_code?: number | null;
  /**
   * How a finished terminal ended: "killed" when it was stopped on purpose, "exited" otherwise.
   * "lost" is set by the hub, not hc: see `markLostAgent`.
   */
  reason?: string | null;
  created_ms?: number;
  finished_ms?: number | null;
  turn?: number;
  /** Only in `hc get`: the terminal's root process and the one in the foreground. */
  pid?: number | null;
  foreground?: { pid?: number | null; name?: string | null; argv?: string[]; cwd?: string } | null;
}

export interface HcStreamEvent {
  type: 'snapshot' | 'created' | 'finished' | 'status' | 'removed' | 'labels' | 'title' | string;
  terminal?: string;
  data?: Record<string, unknown>;
  terminals?: HcTerminalInfo[];
}

export function buildHcEnv(): NodeJS.ProcessEnv {
  const home = process.env.HOME || os.homedir() || '/root';
  const extraPaths = [
    `${home}/.local/bin`,
    `${home}/.opencode/bin`,
    `${home}/.herdr/bin`,
    `${home}/.cargo/bin`,
    '/usr/local/bin',
  ];
  const currentPath = process.env.PATH || '';
  const mergedPath = [...extraPaths, currentPath].filter(Boolean).join(':');
  return { ...process.env, PATH: mergedPath };
}

export function inferProviderFromArgv(argv: string[] = [], labels: Record<string, string> = {}): {
  provider: ProviderId;
  model: string;
  effort?: string;
  role: string;
  name: string;
} {
  const labelProv = labels.provider as ProviderId | undefined;
  const labelModel = labels.model || '';
  const labelRole = labels.role || '';
  const labelName = labels.name || '';
  const bin = path.basename(argv[0] || '').toLowerCase();

  let provider: ProviderId = labelProv || 'gemini-neon';
  if (!labelProv) {
    if (bin.includes('claude')) provider = 'claude';
    else if (bin.includes('codex')) provider = 'codex';
    else if (bin.includes('opencode')) provider = 'opencode';
    else if (bin.includes('ollama')) provider = 'ollama';
    else if (bin.includes('agy') || bin.includes('gemini')) provider = 'gemini-neon';
    else provider = 'gemini-neon';
  }

  let model = labelModel || 'default';
  if (!labelModel) {
    const modelIdx = argv.findIndex((a) => a === '--model' || a === '-m');
    if (modelIdx >= 0 && argv[modelIdx + 1]) model = argv[modelIdx + 1];
  }

  const role = labelRole || (bin === 'sh' || bin === 'bash' || bin === 'zsh' ? 'shell' : 'worker');
  const name = labelName || (role === 'orchestrator' ? 'Main Lead' : role);
  return { provider, model, effort: labels.effort || undefined, role, name };
}

export function sessionSendTarget(nodes: AgentRunRecord[], sessionId: string, domain: DomainName,
  address: string, terminal: HcTerminalInfo | null) {
  if (!terminal || terminal.address !== address || terminal.labels?.session !== sessionId ||
      (terminal.labels.domain !== undefined && terminal.labels.domain !== domain)) return;
  return nodes.find(node => node.session_id === sessionId && node.herdr_id === address);
}

// The web composer already expands normal slash commands. Never scan annotation text here.
export function withPickedSkill(
  message: string,
  slug: unknown,
  domain: DomainName,
  skills: SkillRecord[],
  mcpServers: McpServerConfig[] = [],
  checkConnections?: (slug: string, ids: string[]) => void,
  toolless = false,
  vaultEnabled = true,
) {
  if (slug === undefined) return message;
  if (typeof slug !== 'string' || !slug.trim()) return null;
  const rawSlug = slug.trim();
  const normalizedSlug = rawSlug.startsWith('/') ? rawSlug : '/' + rawSlug;
  const skill = skills.find(sk => (sk.slug === rawSlug || sk.slug === normalizedSlug) && sk.enabled !== 0);
  if (!skill) return null;
  let domains: unknown;
  try { domains = JSON.parse(skill.domains_json); } catch { return null; }
  if (!Array.isArray(domains) || !domains.includes(domain)) return null;
  if (domain === 'WORK' && skill.verified !== 1) return null;
  let requiredMcps: unknown;
  try { requiredMcps = JSON.parse(skill.required_mcps_json ?? '[]'); } catch { return null; }
  if (!Array.isArray(requiredMcps)) return null;
  const connections = new Set<string>();
  for (const id of requiredMcps) {
    if (typeof id !== 'string') return null;
    const cfg = resolveMcpName(id, mcpServers);
    if (!cfg || (!vaultEnabled && cfg === vaultBuiltin) || !isMcpAllowedInDomain(cfg, domain)) return null;
    if (!('kind' in cfg)) {
      if (toolless) return null; // Headless runs cannot reach user connections.
      connections.add(cfg.id);
    }
  }
  if (connections.size) checkConnections?.(skill.slug, [...connections]);
  return `${message}\n\n---\n[Skill ${skill.slug} — ${skill.name}]\n${skill.prompt_template}`;
}

export const LOST_AGENT_ERROR = 'This agent has terminated and its terminal is now a plain shell. Restart the agent first.';
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'nu', 'pwsh']);
const AGENT_CLIS = ['claude', 'codex', 'opencode', 'agy', 'gemini', 'ollama'];
const programName = (arg?: string | null) => path.basename(arg || '').replace(/^-/, '').toLowerCase();

/**
 * Agents run in `--keep` terminals. After a reboot hc brings those back in place, with the same address
 * and labels and state "live", but with a plain shell instead of the agent. Report such a terminal as
 * finished, so nothing takes the shell for the agent. Needs `hc get` or event data: `hc ls` has no argv.
 */
export function markLostAgent<T extends HcTerminalInfo>(term: T): T {
  if (term.state !== 'live' || !term.labels?.session || !term.labels.provider || term.status) return term;
  const [bin, ...args] = term.argv ?? [];
  // Agents are never launched as a bare shell. A shell with a command may be hc resuming the agent.
  if (!SHELLS.has(programName(bin)) || args.some(a => !/^(-l|-i|-il|-li|--login)$/.test(a))) return term;
  // The user may have started an agent again by hand in the recovered shell.
  const running = [term.foreground?.name, ...(term.foreground?.argv ?? []).slice(0, 2)].map(programName);
  if (running.some(name => AGENT_CLIS.some(cli => name.startsWith(cli)))) return term;
  return { ...term, state: 'finished', reason: 'lost' };
}

export function mapHcTerminalStatus(term: Partial<HcTerminalInfo>): AgentStatus {
  if (term.state === 'finished') {
    if (term.reason === 'killed' || term.reason === 'lost') return 'done';
    return term.exit_code && term.exit_code !== 0 ? 'error' : 'done';
  }
  const rawStatus = term.status as HcTerminalStatus | string | null | undefined;
  const st = typeof rawStatus === 'string' ? rawStatus : rawStatus?.state;
  if (st === 'working') return 'working';
  if (st === 'blocked') return 'blocked';
  if (st === 'error') return 'error';
  if (st === 'done') return 'done';
  return 'idle';
}

export function resolveOpencodeBin(): string {
  const candidate = path.join(os.homedir(), '.opencode/bin/opencode');
  return fs.existsSync(candidate) ? candidate : 'opencode';
}

/** Flags that start each CLI in its "Auto" mode; the last codex one is from earlier releases of the hub. */
const AUTO_MODE_FLAGS = [
  '--dangerously-skip-permissions',
  '--approve-for-me',
  '--auto',
  '--dangerously-bypass-approvals-and-sandbox',
];

export function isAutoModeArgv(argv: string[] | undefined): boolean {
  return Boolean(argv?.some((a) => AUTO_MODE_FLAGS.includes(a)));
}

type ProbedEffortLaunch = { opencodeVariant?: boolean; ollamaBaseUrl?: string };

export function providerEffortArgs(provider: ProviderId, effort?: string, launch?: ProbedEffortLaunch): string[] {
  // Effort can come back from the database or a terminal label, so check it before it reaches argv.
  if (effort === undefined || !/^[a-z][a-z0-9_-]{0,39}$/.test(effort)) return [];
  switch (provider) {
    case 'claude':
    case 'gemini-neon':
      return ['--effort', effort];
    case 'codex':
      return ['-c', `model_reasoning_effort=${effort}`];
    // These launch paths are unverified here. Only live discovery supplies a launch capability.
    case 'opencode':
      return launch?.opencodeVariant ? ['--variant', effort] : [];
    case 'ollama':
      return launch?.ollamaBaseUrl && ['low', 'medium', 'high'].includes(effort) ? [`--think=${effort}`] : [];
    default:
      return [];
  }
}

export function providerToCliBinary(
  provider: ProviderId,
  model: string,
  options?: {
    task?: string;
    mcp?: Pick<McpLaunch, 'args'>;
    effort?: string;
    effortLaunch?: ProbedEffortLaunch;
    bypassPermissions?: boolean;
    permissionMode?: PermissionMode;
    addDirs?: string[];
    /** Claude Code hooks passed with --settings. */
    claudeHooks?: Record<string, unknown>;
  },
): string[] {
  const trimmed = (model || '').trim();
  const hasExplicitModel = Boolean(trimmed && trimmed !== 'default' && trimmed !== 'auto');
  const task = options?.task?.trim();
  const mode: PermissionMode =
    options?.permissionMode || (options?.bypassPermissions ? 'auto' : 'ask');

  switch (provider) {
    case 'claude': {
      // Seasonal screen animations redraw constantly and garble what the hub reads from the terminal.
      const args = ['claude', ...providerEffortArgs(provider, options?.effort), '--settings',
        JSON.stringify({ prefersReducedMotion: true, ...(options?.claudeHooks ? { hooks: options.claudeHooks } : {}) })];
      if (hasExplicitModel) args.push('--model', trimmed);
      if (mode === 'auto') args.push('--dangerously-skip-permissions');
      else if (mode === 'accept-edits') args.push('--permission-mode', 'acceptEdits');
      else if (mode === 'plan') args.push('--permission-mode', 'plan');
      if (options?.mcp) args.push(...options.mcp.args);
      if (task) args.push(...(options?.mcp ? ['--'] : []), task);
      return args;
    }
    case 'gemini-neon': {
      const args = ['agy', '--model', hasExplicitModel ? trimmed : 'gemini-4-neon-medium', ...providerEffortArgs(provider, options?.effort)];
      if (mode === 'auto') args.push('--dangerously-skip-permissions');
      else if (mode === 'accept-edits') args.push('--mode', 'accept-edits');
      else if (mode === 'plan') args.push('--mode', 'plan');
      if (task) args.push('-i', task);
      return args;
    }
    case 'codex': {
      const args = ['codex', '--no-daemon', ...providerEffortArgs(provider, options?.effort)];
      if (hasExplicitModel) args.push('--model', trimmed);
      // Auto keeps the workspace-write sandbox and has approval requests reviewed automatically.
      if (mode === 'auto') {
        args.push('--approve-for-me');
        for (const dir of options?.addDirs || []) args.push('--add-dir', dir);
      }
      if (options?.mcp) args.push(...options.mcp.args);
      if (task) args.push(...(options?.mcp ? ['--'] : []), task);
      return args;
    }
    case 'opencode': {
      const args = [resolveOpencodeBin(), ...providerEffortArgs(provider, options?.effort, options?.effortLaunch)];
      if (hasExplicitModel) args.push('-m', trimmed);
      if (mode === 'auto') args.push('--auto');
      if (task) args.push('--prompt', task);
      return args;
    }
    case 'ollama': {
      const flags = providerEffortArgs(provider, options?.effort, options?.effortLaunch);
      const base = options?.effortLaunch?.ollamaBaseUrl;
      // hc launches in its own environment. Target the same server that advertised these levels.
      const argv = flags.length && base ? ['env', `OLLAMA_HOST=${base}`, 'ollama'] : ['ollama'];
      return [...argv, 'run', ...flags, trimmed || 'qwen2.5-coder:32b'];
    }
    default: {
      const args = ['agy', '--model', hasExplicitModel ? trimmed : 'gemini-4-neon-medium'];
      if (mode === 'auto') args.push('--dangerously-skip-permissions');
      else if (mode === 'accept-edits') args.push('--mode', 'accept-edits');
      else if (mode === 'plan') args.push('--mode', 'plan');
      if (task) args.push('-i', task);
      return args;
    }
  }
}

export function providerToHeadlessArgs(
  provider: ProviderId,
  model: string,
  prompt: string,
  allowPermissions = false,
  addDirs: string[] = [],
  effort?: string,
  effortLaunch?: ProbedEffortLaunch,
  mcp?: Pick<McpLaunch, 'args'>,
): { cmd: string; args: string[]; streamMode: 'agy-json' | 'claude-json' | 'plain' } {
  const trimmed = (model || '').trim();
  const hasExplicitModel = Boolean(trimmed && trimmed !== 'default' && trimmed !== 'auto');
  const resolvedModel = hasExplicitModel ? trimmed : 'gemini-4-neon-medium';
  const addDirFlags = addDirs.flatMap((dir) => ['--add-dir', dir]);
  const effortFlags = providerEffortArgs(provider, effort, effortLaunch);
  switch (provider) {
    case 'gemini-neon':
      return {
        cmd: 'agy',
        streamMode: 'agy-json',
        args: allowPermissions
          ? [
              '-p',
              prompt,
              '--output-format',
              'stream-json',
              '--dangerously-skip-permissions',
              '--model',
              resolvedModel,
              ...effortFlags,
              ...addDirFlags,
            ]
          : [
              '-p',
              prompt,
              '--output-format',
              'stream-json',
              '--mode',
              'accept-edits',
              '--model',
              resolvedModel,
              ...effortFlags,
              ...addDirFlags,
            ],
      };
    case 'claude':
      return {
        cmd: 'claude',
        streamMode: 'claude-json',
        args: ['-p', '--output-format', 'stream-json', '--verbose',
          ...(hasExplicitModel ? ['--model', resolvedModel] : []), ...effortFlags, ...addDirFlags,
          ...(mcp?.args ?? ['--strict-mcp-config']), ...(prompt ? ['--', prompt] : [])],
      };
    case 'codex':
      return {
        cmd: 'codex',
        streamMode: 'plain',
        args: [...effortFlags, 'exec', ...(hasExplicitModel ? ['--model', resolvedModel] : []),
          ...(mcp?.args ?? []), '--', prompt],
      };
    case 'opencode': {
      const args = ['run', ...effortFlags];
      if (hasExplicitModel) args.push('-m', resolvedModel);
      if (allowPermissions) args.push('--auto');
      args.push(prompt);
      return {
        cmd: resolveOpencodeBin(),
        streamMode: 'plain',
        args,
      };
    }
    case 'ollama': {
      const [cmd, ...args] = providerToCliBinary(provider, model, { effort, effortLaunch });
      return { cmd, args: [...args, prompt], streamMode: 'plain' };
    }
    default:
      return {
        cmd: 'agy',
        streamMode: 'agy-json',
        args: allowPermissions
          ? [
              '-p',
              prompt,
              '--output-format',
              'stream-json',
              '--dangerously-skip-permissions',
              '--model',
              resolvedModel,
              ...addDirFlags,
            ]
          : [
              '-p',
              prompt,
              '--output-format',
              'stream-json',
              '--mode',
              'accept-edits',
              '--model',
              resolvedModel,
              ...addDirFlags,
            ],
      };
  }
}

function shortPath(raw: unknown, cwd?: string): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (cwd && trimmed.startsWith(cwd)) {
    const rel = path.relative(cwd, trimmed);
    if (rel && !rel.startsWith('..')) return rel;
  }
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length > 3) {
    return parts.slice(-3).join('/');
  }
  return trimmed;
}

function truncateText(raw: unknown, max = 96): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

const MAX_DIFF_LINES = 80;
const MAX_OUTPUT_FULL = 4000;

function buildInlineDiffFromStrings(
  filePath: string,
  oldText: string,
  newText: string,
  startLine = 1
): RunActivityDiff | undefined {
  const oldLines = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const newLines = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');
  if (oldLines.length === 0 && newLines.length === 0) return undefined;

  // Trim common prefix & suffix for a crisp, focused diff
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const delSlice = oldLines.slice(prefix, oldLines.length - suffix);
  const addSlice = newLines.slice(prefix, newLines.length - suffix);
  if (delSlice.length === 0 && addSlice.length === 0) return undefined;

  const lines: RunActivityDiffLine[] = [];
  const ctxBefore = Math.max(0, prefix - 2);
  for (let i = ctxBefore; i < prefix; i++) {
    lines.push({ kind: 'ctx', oldLine: startLine + i, newLine: startLine + i, text: oldLines[i] });
  }
  for (let i = 0; i < delSlice.length; i++) {
    lines.push({ kind: 'del', oldLine: startLine + prefix + i, text: delSlice[i] });
  }
  for (let i = 0; i < addSlice.length; i++) {
    lines.push({ kind: 'add', newLine: startLine + prefix + i, text: addSlice[i] });
  }
  const ctxAfterEnd = Math.min(oldLines.length, oldLines.length - suffix + 2);
  for (let i = oldLines.length - suffix; i < ctxAfterEnd; i++) {
    const newIdx = newLines.length - suffix + (i - (oldLines.length - suffix));
    lines.push({ kind: 'ctx', oldLine: startLine + i, newLine: startLine + newIdx, text: oldLines[i] });
  }

  const truncated = lines.length > MAX_DIFF_LINES;
  return {
    filePath,
    additions: addSlice.length,
    removals: delSlice.length,
    lines: truncated ? lines.slice(0, MAX_DIFF_LINES) : lines,
    truncated,
  };
}

function parseUnifiedDiff(raw: string, fallbackFile = 'diff'): RunActivityDiff | undefined {
  if (!raw || (!raw.includes('\n+') && !raw.includes('\n-') && !raw.startsWith('diff '))) return undefined;
  const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
  let filePath = fallbackFile;
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let removals = 0;
  let sawDiffMarker = false;
  const lines: RunActivityDiffLine[] = [];

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      const m = /b\/(.+)$/.exec(line);
      if (m) filePath = m[1];
      sawDiffMarker = true;
      continue;
    }
    if (line.startsWith('+++ b/')) {
      filePath = line.slice(6).trim() || filePath;
      sawDiffMarker = true;
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('index ')) {
      sawDiffMarker = true;
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
      }
      sawDiffMarker = true;
      lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions++;
      lines.push({ kind: 'add', newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removals++;
      lines.push({ kind: 'del', oldLine: oldLine++, text: line.slice(1) });
    } else if (sawDiffMarker && line.startsWith(' ')) {
      lines.push({ kind: 'ctx', oldLine: oldLine++, newLine: newLine++, text: line.slice(1) });
    }
  }

  if (!sawDiffMarker && additions + removals === 0) return undefined;
  if (additions === 0 && removals === 0) return undefined;
  const truncated = lines.length > MAX_DIFF_LINES;
  return {
    filePath,
    additions,
    removals,
    lines: truncated ? lines.slice(0, MAX_DIFF_LINES) : lines,
    truncated,
  };
}

function summarizeToolOutput(raw: unknown): {
  outputPreview?: string;
  outputFull?: string;
  outputLineCount?: number;
} {
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
          return String((item as Record<string, unknown>).text);
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const candidate = obj.output ?? obj.stdout ?? obj.content ?? obj.text ?? obj.result;
    if (typeof candidate === 'string') text = candidate;
    else {
      try {
        text = JSON.stringify(raw);
      } catch {
        text = '';
      }
    }
  }

  const trimmed = text.trim();
  if (!trimmed) return {};
  const allLines = trimmed.replace(/\r\n/g, '\n').split('\n');
  const previewLines = allLines.slice(0, 2).map((l) => (l.length > 140 ? `${l.slice(0, 139)}…` : l));
  const outputPreview = previewLines.join('\n');
  const outputFull = trimmed.length > MAX_OUTPUT_FULL ? `${trimmed.slice(0, MAX_OUTPUT_FULL)}\n…(truncated)` : trimmed;
  return {
    outputPreview,
    outputFull: allLines.length > 2 || trimmed.length > 140 ? outputFull : undefined,
    outputLineCount: allLines.length,
  };
}

function extractEditDiff(
  params: Record<string, unknown>,
  displayPath: string
): RunActivityDiff | undefined {
  const oldStr = params.Target ?? params.old_string ?? params.TargetContent ?? params.old_str;
  const newStr = params.Replacement ?? params.new_string ?? params.ReplacementContent ?? params.new_str;
  const startLine =
    typeof params.StartLine === 'number'
      ? params.StartLine
      : typeof params.start_line === 'number'
        ? params.start_line
        : 1;

  if (typeof oldStr === 'string' || typeof newStr === 'string') {
    return buildInlineDiffFromStrings(
      displayPath,
      typeof oldStr === 'string' ? oldStr : '',
      typeof newStr === 'string' ? newStr : '',
      startLine
    );
  }

  // Multi-edit arrays (edit_file Edits / multi_replace_file_content ReplacementChunks)
  const edits = Array.isArray(params.Edits)
    ? params.Edits
    : Array.isArray(params.ReplacementChunks)
      ? params.ReplacementChunks
      : null;
  if (edits && edits.length > 0) {
    const combinedLines: RunActivityDiffLine[] = [];
    let additions = 0;
    let removals = 0;
    for (const item of edits) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const o = typeof (e.Target ?? e.TargetContent) === 'string' ? String(e.Target ?? e.TargetContent) : '';
      const n =
        typeof (e.Replacement ?? e.ReplacementContent) === 'string'
          ? String(e.Replacement ?? e.ReplacementContent)
          : '';
      const sl = typeof e.StartLine === 'number' ? e.StartLine : 1;
      const part = buildInlineDiffFromStrings(displayPath, o, n, sl);
      if (part) {
        if (combinedLines.length > 0) combinedLines.push({ kind: 'hunk', text: '@@ … @@' });
        combinedLines.push(...part.lines);
        additions += part.additions;
        removals += part.removals;
      }
    }
    if (combinedLines.length > 0) {
      const truncated = combinedLines.length > MAX_DIFF_LINES;
      return {
        filePath: displayPath,
        additions,
        removals,
        lines: truncated ? combinedLines.slice(0, MAX_DIFF_LINES) : combinedLines,
        truncated,
      };
    }
  }

  return undefined;
}

function describeToolCall(
  toolName: string,
  params: Record<string, unknown> = {},
  provider?: ProviderId,
  cwd?: string
): Pick<RunActivityItem, 'kind' | 'label' | 'toolVerb' | 'command' | 'target' | 'detail' | 'outputPreview' | 'diff' | 'provider'> {
  const lower = toolName.toLowerCase();
  const filePath =
    params.Path ?? params.path ?? params.file_path ?? params.AbsolutePath ?? params.TargetFile ?? params.target_file;
  const cmdLine = params.CommandLine ?? params.command ?? params.cmd;
  const toolSummary = params.toolSummary ?? params.description;
  const relPath = shortPath(filePath, cwd);

  if (lower === 'read_file' || lower === 'view_file' || lower === 'read') {
    return {
      kind: 'tool',
      label: 'Reading',
      toolVerb: 'Read',
      command: relPath,
      target: relPath,
      detail: typeof filePath === 'string' ? filePath : undefined,
    };
  }
  if (
    lower === 'edit_file' ||
    lower === 'replace_file_content' ||
    lower === 'multi_replace_file_content' ||
    lower === 'edit' ||
    lower === 'sed_file'
  ) {
    const diff = extractEditDiff(params, relPath || 'file');
    const summary = diff
      ? `Updated with ${diff.additions} ${diff.additions === 1 ? 'addition' : 'additions'} and ${diff.removals} ${diff.removals === 1 ? 'removal' : 'removals'}`
      : undefined;
    return {
      kind: 'tool',
      label: 'Editing',
      toolVerb: 'Update',
      command: relPath,
      target: relPath,
      detail: typeof filePath === 'string' ? filePath : undefined,
      outputPreview: summary,
      diff,
    };
  }
  if (lower === 'write_file' || lower === 'write_to_file' || lower === 'write') {
    const content = params.Content ?? params.content ?? params.CodeContent;
    const diff =
      typeof content === 'string' && content.length > 0
        ? buildInlineDiffFromStrings(relPath || 'file', '', content, 1)
        : undefined;
    const summary = diff
      ? `Wrote ${diff.additions} ${diff.additions === 1 ? 'line' : 'lines'}`
      : undefined;
    return {
      kind: 'tool',
      label: 'Writing',
      toolVerb: 'Write',
      command: relPath,
      target: relPath,
      detail: typeof filePath === 'string' ? filePath : undefined,
      outputPreview: summary,
      diff,
    };
  }
  if (lower === 'run_command' || lower === 'bash') {
    const cmdText = typeof cmdLine === 'string' ? cmdLine.replace(/\s+/g, ' ').trim() : undefined;
    return {
      kind: 'tool',
      label: 'Running',
      toolVerb: 'Bash',
      command: truncateText(cmdText || toolSummary, 110),
      target: truncateText(toolSummary || cmdText, 72),
      detail: cmdText,
    };
  }
  if (lower === 'grep_search' || lower === 'grep') {
    const q = truncateText(params.Query ?? params.pattern ?? params.query, 64);
    return {
      kind: 'tool',
      label: 'Searching',
      toolVerb: 'Search',
      command: q,
      target: q,
      detail: typeof params.SearchPath === 'string' ? params.SearchPath : undefined,
    };
  }
  if (lower === 'find_by_name' || lower === 'glob' || lower === 'list_dir') {
    const p = shortPath(params.Pattern ?? params.pattern ?? params.SearchDirectory ?? params.DirectoryPath, cwd);
    return {
      kind: 'tool',
      label: 'Exploring',
      toolVerb: 'Glob',
      command: p,
      target: p,
      detail: typeof params.SearchDirectory === 'string' ? params.SearchDirectory : undefined,
    };
  }
  if (lower === 'search_web' || lower === 'websearch' || lower === 'read_url_content' || lower === 'webfetch') {
    const q = truncateText(params.query ?? params.Url ?? params.url, 72);
    return {
      kind: 'tool',
      label: 'Searching web',
      toolVerb: 'Web',
      command: q,
      target: q,
    };
  }
  if (lower === 'invoke_subagent' || lower === 'agent' || lower === 'task' || lower === 'swarm') {
    const target = truncateText(params.Role ?? params.name ?? params.description ?? params.TypeName, 48);
    return {
      kind: 'worker',
      label: 'Started worker',
      toolVerb: 'Agent',
      command: target || 'subagent',
      target: target || 'subagent',
      detail: truncateText(params.Prompt ?? params.brief ?? params.prompt, 160),
      provider,
    };
  }

  const humanized = toolName.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  const firstStr = Object.values(params).find((v) => typeof v === 'string' && v.trim().length > 0);
  const brief = truncateText(firstStr, 64);
  return {
    kind: 'tool',
    label: humanized,
    toolVerb: humanized,
    command: brief,
    target: brief,
  };
}

/** Agent CLIs run on the hub even when the checkout is on an SSH host. */
export function interactiveAgentCwd(requested: string): string {
  const resolved = expandHome(requested);
  return fs.existsSync(resolved) ? resolved : os.homedir();
}

export class HerdrCoreBridge {
  mcpLauncher?: McpLaunchManager;
  /** Called only for a new process, including retries and headless fallback. */
  /** Worktree rules for a session's agents; set by the hub. */
  worktreePolicy?: (sessionId: string) => WorktreePolicy | undefined;
  /** The session's domain; set by the hub. WORK agents start without the personal `gh` login. */
  sessionDomain?: (sessionId: string) => DomainName | undefined;
  sessionLaunch?: (id: string, provider: ProviderId, role?: string, purpose?: 'commit') => Promise<{ cwd: string; brief?: string; remoteProject?: boolean } | undefined>;
  private readonly bin: string;

  constructor(
    bin = process.env.HERDR_BIN || 'hc',
    private readonly probedEffortLaunch?: (
      provider: ProviderId, model: string, effort: string | undefined, mode: 'tui' | 'run',
    ) => ProbedEffortLaunch,
  ) {
    this.bin = bin;
  }

  async listTerminals(includeAll = true, strict = false): Promise<HcTerminalInfo[]> {
    try {
      const args = includeAll ? ['ls', '--all', '--json'] : ['ls', '--json'];
      const { stdout } = await execFileAsync(this.bin, args, {
        timeout: 5_000,
        env: buildHcEnv(),
      });
      const parsed = JSON.parse(stdout) as { terminals?: Array<HcTerminalInfo & { status?: HcTerminalStatus | string | null }> };
      if (!Array.isArray(parsed.terminals)) throw new Error('Invalid terminal snapshot');
      const terms = await this.markLostAgents(
        parsed.terminals.map((t) => ({
          ...t,
          status: typeof t.status === 'string' ? { state: t.status } : t.status,
        }))
      );
      return this.markCodexPrompts(terms);
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  }

  private readonly listing = new Map<boolean, Promise<HcTerminalInfo[]>>();

  /**
   * `listTerminals` for read-only views: callers arriving while one runs share its result, which they must
   * not change. Anything that acts on a terminal asks hc itself.
   */
  async sharedTerminals(includeAll = true, strict = false): Promise<HcTerminalInfo[]> {
    let pending = this.listing.get(includeAll);
    if (!pending) {
      const started = this.listTerminals(includeAll, true).finally(() => {
        if (this.listing.get(includeAll) === started) this.listing.delete(includeAll);
      });
      this.listing.set(includeAll, started);
      pending = started;
    }
    try {
      return await pending;
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  }

  /** The last `hc get` check of each terminal that `hc ls` shows running a shell. */
  private readonly shellChecks = new Map<string, { at: number; lost?: HcTerminalInfo }>();

  /** `hc ls` rows lack argv and labels, so terminals showing a shell are looked up, at most every 10 s. */
  private async markLostAgents(terms: HcTerminalInfo[]): Promise<HcTerminalInfo[]> {
    return Promise.all(terms.map(async (t) => {
      if (t.state !== 'live' || t.status) {
        this.shellChecks.delete(t.address);
        return t;
      }
      let check = this.shellChecks.get(t.address);
      if (!check && !SHELLS.has(programName(t.agent))) return t;
      if (!check || Date.now() - check.at > 10_000) {
        const term = await this.getTerminal(t.address, { timeout: 5_000, inspectPrompt: false });
        // A failed lookup proves nothing: keep the last known answer.
        if (term) {
          check = { at: Date.now(), lost: term.reason === 'lost' ? term : undefined };
          this.shellChecks.set(t.address, check);
        }
      }
      return check?.lost ?? t;
    }));
  }

  /** The last screen check of each Codex terminal, refreshed at most this often. */
  private readonly codexPrompts = new Map<string, { at: number; title: string | null; read: Promise<void> }>();

  /**
   * Marks Codex terminals showing an approval menu as blocked. A list uses the last check and refreshes
   * it behind, so polling never waits on screen reads; `fresh` waits, for callers about to type.
   */
  private async markCodexPrompts<T extends HcTerminalInfo>(terms: T[], fresh = false): Promise<T[]> {
    return Promise.all(
      terms.map(async (t) => {
        const codex =
          t.agent === 'codex' || t.labels?.provider === 'codex' || path.basename(t.argv?.[0] || '') === 'codex';
        const status = typeof t.status === 'string' ? t.status : t.status?.state;
        if (!codex || t.state !== 'live' || status === 'blocked') return t;
        let seen = this.codexPrompts.get(t.address);
        if (!seen || Date.now() - seen.at > 4_000) {
          const next = { at: Date.now(), title: seen?.title ?? null, read: Promise.resolve() };
          next.read = this.readTerminalText(t.address, 60).then((screen) => {
            next.title = codexApprovalPrompt(screen);
          });
          this.codexPrompts.set(t.address, next);
          seen = next;
        }
        if (fresh) await seen.read;
        return seen.title ? { ...t, status: { state: 'blocked', msg: seen.title } } : t;
      })
    );
  }

  /** Terminals (finished ones included) carrying all of these labels. Null when hc failed. */
  async listTerminalsByLabel(labels: Record<string, string>, timeout = 5_000): Promise<HcTerminalInfo[] | null> {
    try {
      const args = ['ls', '--all', '--json'];
      for (const [k, v] of Object.entries(labels)) args.push('--label', `${k}=${v}`);
      const { stdout } = await execFileAsync(this.bin, args, { timeout, env: buildHcEnv() });
      const parsed = JSON.parse(stdout) as { terminals?: HcTerminalInfo[] };
      return Array.isArray(parsed.terminals) ? parsed.terminals : null;
    } catch {
      return null;
    }
  }

  async getTerminal(address: string, options?: { timeout: number; inspectPrompt: boolean }): Promise<HcTerminalInfo | null> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['get', address, '--json'], {
        timeout: options?.timeout ?? 5_000,
        env: buildHcEnv(),
      });
      const parsed = markLostAgent(JSON.parse(stdout) as HcTerminalInfo);
      if (options?.inspectPrompt === false) return parsed;
      const [term] = await this.markCodexPrompts([parsed], true);
      return term;
    } catch {
      return null;
    }
  }

  /** Starts a shell command in its own detached terminal, for the UI to attach to. */
  async runCommandTerminal(command: string): Promise<string> {
    const { stdout } = await execFileAsync(
      this.bin,
      ['run', '--bg', '--json', '--no-parent', '--cwd', os.homedir(), '--', 'bash', '-lc', command],
      { timeout: 15_000, env: buildHcEnv() }
    );
    const address = /"(?:address|terminal)"\s*:\s*"([^"]+)"/.exec(stdout)?.[1];
    if (!address) throw new Error(`Could not read terminal id from hc: ${stdout.slice(0, 200)}`);
    return address;
  }

  async killTerminal(address: string): Promise<boolean> {
    try {
      await execFileAsync(this.bin, ['kill', address], { timeout: 5_000, env: buildHcEnv() });
      return true;
    } catch {
      return false;
    } finally {
      this.listing.clear();
    }
  }

  async removeTerminal(address: string): Promise<boolean> {
    try {
      await execFileAsync(this.bin, ['rm', address], { timeout: 5_000, env: buildHcEnv() });
      return true;
    } catch {
      return false;
    } finally {
      this.listing.clear();
    }
  }

  async putFile(address: string, localFilePath: string): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['put', '--json', address, localFilePath], {
        timeout: 15_000,
        env: buildHcEnv(),
      });
      const trimmed = stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as { path?: string; dest?: string; file?: string };
          const landed = parsed.path || parsed.dest || parsed.file;
          if (landed) return { ok: true, path: landed };
        } catch {
          // fall through to plain-text parsing
        }
      }
      const firstLine = trimmed.split('\n').map((l) => l.trim()).find(Boolean);
      return { ok: true, path: firstLine || localFilePath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  // Share the screen check and initialization wait across startup, polling and sends.
  private readonly bypassChecks = new Map<string, Promise<boolean>>();
  private readonly bypassAttempts = new Map<string, boolean>();
  private readonly claudeStartups = new Map<string, Promise<void>>();

  async acceptClaudeBypassPromptIfPresent(herdrId: string): Promise<boolean> {
    const pending = this.bypassChecks.get(herdrId);
    if (pending) return pending;
    if (this.bypassAttempts.get(herdrId)) return false;

    const check = (async () => {
      const raw = await this.readTerminalText(herdrId, 40);
      if (!/bypass permissions mode/i.test(raw)) return false;
      const acceptOpt = parseBlockedTerminalPrompt(raw, '').options.find(
        o => o.kind === 'approve' && /yes,\s*i accept/i.test(o.label),
      );
      if (!acceptOpt) return false;

      // A failed hc call may have delivered some keys. Never replay navigation.
      if (this.bypassAttempts.has(herdrId)) {
        throw new Error('Claude bypass confirmation needs manual input in the terminal.');
      }
      this.bypassAttempts.set(herdrId, false);
      const sent = await this.sendKeys(herdrId, acceptOpt.keys);
      if (!sent.ok) throw new Error(`Claude bypass confirmation failed: ${sent.output}`);
      this.bypassAttempts.set(herdrId, true);
      await delay(800);
      return true;
    })();
    this.bypassChecks.set(herdrId, check);
    try {
      return await check;
    } finally {
      this.bypassChecks.delete(herdrId);
    }
  }

  private async watchClaudeStartup(herdrId: string): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt++) {
      await delay(600);
      const term = await this.getTerminal(herdrId, { timeout: 1000, inspectPrompt: false });
      if (term?.state === 'finished' || this.bypassAttempts.has(herdrId)) return;
      if (await this.acceptClaudeBypassPromptIfPresent(herdrId)) return;
    }
  }

  async sendKeys(address: string, keys: string[]): Promise<{ ok: boolean; output: string }> {
    const safeKeys = keys
      .map((k) => k.trim())
      .filter((k) => /^[a-zA-Z0-9_+-]{1,24}$/.test(k));
    if (safeKeys.length === 0) {
      return { ok: false, output: 'No valid key names provided' };
    }
    try {
      const { stdout } = await execFileAsync(this.bin, ['keys', '--json', address, ...safeKeys], {
        timeout: 10_000,
        env: buildHcEnv(),
      });
      return { ok: true, output: stdout.trim() || `Sent keys (${safeKeys.join(' ')}) to ${address}` };
    } catch (err) {
      return { ok: false, output: (err as Error).message };
    }
  }

  /** Pastes text literally (argv, never a key name) and presses Enter; --force because the agent is blocked on its dialog. */
  async sendLiteralText(address: string, text: string): Promise<{ ok: boolean; output: string }> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['send', '--json', '--force', address, '--', text], {
        timeout: 10_000,
        env: buildHcEnv(),
      });
      return { ok: true, output: stdout.trim() || `Sent text to ${address}` };
    } catch (err) {
      return { ok: false, output: (err as Error).message };
    }
  }

  async interruptTerminal(address: string): Promise<{ ok: boolean; output: string }> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['interrupt', '--json', address], {
        timeout: 12_000,
        env: buildHcEnv(),
      });
      return { ok: true, output: stdout.trim() || `Interrupted ${address}` };
    } catch (err) {
      return { ok: false, output: (err as Error).message };
    }
  }

  // Commit prompts already contain the diff. Never forward the interactive SSH brief.
  async oneShotLaunch(sessionId: string, provider: ProviderId, cwd: string) {
    if (!this.sessionLaunch) throw new Error('Session launch check unavailable');
    const launch = await this.sessionLaunch(sessionId, provider, undefined, 'commit');
    const folder = launch?.cwd ?? expandHome(cwd);
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Commit message folder unavailable: ${folder}`);
    }
    return {
      cwd: folder,
      codexFlags: launch?.remoteProject && provider === 'codex' ? ['--skip-git-repo-check'] : [],
    };
  }

  async spawnInteractiveAgent(params: {
    preparedMcp?: McpLaunch;
    pendingMcps?: string[];
    provider: ProviderId;
    model: string;
    effort?: string;
    cwd: string;
    sessionId: string;
    sessionTitle: string;
    role: string;
    name: string;
    parentHerdrId?: string;
    task?: string;
    bypassPermissions?: boolean;
    permissionMode?: PermissionMode;
    /** Folders outside cwd that a sandboxed agent may write to. */
    addDirs?: string[];
  }): Promise<{ herdrId: string; simulated: boolean; output: string; terminal?: HcTerminalInfo | null; mcp?: McpLaunch }> {
    const launch = await this.sessionLaunch?.(params.sessionId, params.provider, params.role).catch(err => {
      params.preparedMcp?.cleanup();
      throw err;
    });
    const cwd = launch?.cwd ?? interactiveAgentCwd(params.cwd);
    const mcp = params.preparedMcp ?? buildMcpLaunch(params, this.mcpLauncher);
    const task = launch?.brief ? [launch.brief, params.task].filter(Boolean).join('\n\n') : params.task;
    const worktrees = this.worktreePolicy?.(params.sessionId);
    // The lead gets these rules in its delegation brief; workers get them with their task.
    const fullTask = task?.trim()
      ? params.parentHerdrId
        ? `${[task.trim(), ...(worktrees?.rules ?? [])].join('\n')}\n\nWhen finished, report back with: ${this.bin} send ${params.parentHerdrId} "<summary>"`
        : task.trim()
      : undefined;

    const cli = providerToCliBinary(params.provider, params.model, {
      mcp,
      task: fullTask && mcp.recipe ? fullTask + '\n\n' + mcp.recipe : fullTask,
      effort: params.effort,
      effortLaunch: this.probedEffortLaunch?.(params.provider, params.model, params.effort, 'tui'),
      bypassPermissions: params.bypassPermissions,
      permissionMode: params.permissionMode,
      addDirs: params.addDirs?.filter((dir) => fs.existsSync(dir)),
      claudeHooks: worktrees?.claudeHooks,
    });

    const args: string[] = [
      'run',
      '--bg',
      '--json',
      '--keep',
      '--cwd',
      cwd,
      '--label',
      `session=${params.sessionId}`,
      '--label',
      `where=${params.sessionTitle} / ${params.role}`,
      '--label',
      `role=${params.role}`,
      '--label',
      `provider=${params.provider}`,
      '--label',
      `model=${params.model || 'default'}`,
      '--label',
      `name=${params.name}`,
    ];
    if (params.effort !== undefined) args.push('--label', `effort=${params.effort}`);
    if (params.parentHerdrId) {
      args.push('--parent', params.parentHerdrId);
    } else {
      args.push('--no-parent');
    }
    args.push('--', ...domainArgv(this.sessionDomain?.(params.sessionId), cli));

    try {
      const { stdout } = await execFileAsync(this.bin, args, {
        timeout: 15_000,
        env: buildHcEnv(),
      });
      let herdrId = '';
      try {
        const parsed = JSON.parse(stdout) as { address?: string; terminal?: { address?: string } };
        herdrId = parsed.address || parsed.terminal?.address || '';
      } catch {
        const idMatch = /\b(t\d[a-z0-9]*|hc-\w+)\b/.exec(stdout);
        herdrId = idMatch ? idMatch[1] : '';
      }
      if (herdrId && params.provider === 'claude' && cli.includes('--dangerously-skip-permissions')) {
        this.bypassAttempts.delete(herdrId);
        const startup = this.watchClaudeStartup(herdrId);
        this.claudeStartups.set(herdrId, startup);
        void startup.catch(() => {
          // The blocked-prompt fallback still offers manual choices.
        }).finally(() => this.claudeStartups.delete(herdrId));
      }
      if (!herdrId) throw new Error('hc returned no terminal address');
      // Ollama's interactive CLI takes no initial task argument.
      if (launch?.brief && params.provider === 'ollama' && fullTask) {
        try {
          const sent = await this.sendMessage(herdrId, fullTask);
          if (sent.simulated) throw new Error('SSH brief delivery failed');
        } catch (err) {
          await this.killTerminal(herdrId);
          throw err;
        }
      }
      // Do not wait for a Codex approval screen before binding its MCP token.
      const terminal = await this.getTerminal(herdrId, { timeout: 2000, inspectPrompt: false });
      return {
        herdrId,
        simulated: false,
        mcp,
        output: `Live hc PTY ${herdrId} (${params.provider}/${params.model || 'default'})`,
        terminal,
      };
    } catch (err) {
      mcp.cleanup();
      const fallbackId = `t${Math.floor(10 + Math.random() * 89)}`;
      return {
        herdrId: fallbackId,
        simulated: true,
        output: `Failed to spawn hc PTY (${(err as Error).message})`,
      };
    }
  }

  startEventStream(onEvent: (ev: HcStreamEvent) => void): () => void {
    let stopped = false;
    let child: ChildProcess | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;

    const connect = () => {
      if (stopped) return;
      child = spawn(this.bin, ['events', '--json'], {
        env: buildHcEnv(),
        stdio: ['ignore', 'pipe', 'ignore'],
      });

      let buf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.startsWith('{')) {
            // Something changed: a listing already running may not show it.
            this.listing.clear();
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              if (Array.isArray(parsed.terminals)) {
                onEvent({
                  type: 'snapshot',
                  terminals: parsed.terminals as HcTerminalInfo[],
                });
              } else if (parsed.method === 'event' && parsed.params && typeof parsed.params === 'object') {
                const p = parsed.params as Record<string, unknown>;
                onEvent({
                  type: String(p.type || ''),
                  terminal: typeof p.terminal === 'string' ? p.terminal : undefined,
                  data: (p.data && typeof p.data === 'object' ? p.data : undefined) as Record<string, unknown> | undefined,
                });
              }
            } catch {
              // ignore malformed JSON lines
            }
          }
          nl = buf.indexOf('\n');
        }
      });

      child.on('exit', () => {
        child = null;
        if (!stopped) {
          reconnectTimer = setTimeout(connect, 2500);
        }
      });
      child.on('error', () => {
        child = null;
        if (!stopped) {
          reconnectTimer = setTimeout(connect, 4000);
        }
      });
    };

    connect();
    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (child) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };
  }

  async spawnAgent(params: {
    provider: ProviderId;
    model: string;
    cwd: string;
    task: string;
    reportTo?: string;
    sessionId?: string;
  }): Promise<{ herdrId: string; simulated: boolean; output: string }> {
    const sessionId = params.sessionId ?? this.mcpLauncher?.parentSession(params.reportTo);
    if (sessionId && (this.mcpLauncher || this.sessionLaunch)) {
      const spawned = await this.spawnInteractiveAgent({ ...params, sessionId, sessionTitle: sessionId,
        role: 'worker', name: 'Worker', parentHerdrId: params.reportTo });
      if (!spawned.simulated) this.mcpLauncher?.recordWorker(sessionId, spawned.herdrId, params, spawned.mcp);
      return { herdrId: spawned.herdrId, simulated: spawned.simulated, output: spawned.output };
    }
    const cli = providerToCliBinary(params.provider, params.model, {
      mcp: buildMcpLaunch({ provider: params.provider }),
      task: params.reportTo
        ? `${params.task}\n\nWhen finished, report back with: ${this.bin} send ${params.reportTo} "<summary>"`
        : params.task,
    });

    try {
      const { stdout } = await execFileAsync(
        this.bin,
        ['run', '--bg', '--cwd', expandHome(params.cwd), '--', ...cli],
        { timeout: 15_000, env: buildHcEnv() }
      );
      const idMatch = /\b(t\d+|hc-\w+)\b/.exec(stdout);
      return {
        herdrId: idMatch ? idMatch[1] : `t${Math.floor(10 + Math.random() * 89)}`,
        simulated: false,
        output: stdout.trim(),
      };
    } catch {
      const fallbackId = `t${Math.floor(10 + Math.random() * 89)}`;
      return {
        herdrId: fallbackId,
        simulated: true,
        output: `Queued ${fallbackId} (${params.provider}/${params.model}): ${params.task}`,
      };
    }
  }

  async readTerminalText(address: string, lines = 160, timeout = 8_000, strict = false): Promise<string> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['read', '--lines', String(lines), address], {
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        env: buildHcEnv(),
      });
      return stdout;
    } catch (err) {
      if (strict) throw err;
      return '';
    }
  }

  async waitForTurn(address: string, timeoutSec = 600): Promise<{ ok: boolean; status?: string; raw?: string }> {
    try {
      const { stdout } = await execFileAsync(
        this.bin,
        ['wait', '--json', '--timeout', String(timeoutSec), address],
        {
          timeout: (timeoutSec + 15) * 1000,
          env: buildHcEnv(),
        }
      );
      const trimmed = stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as { status?: string | { state?: string }; reason?: string };
          const st =
            typeof parsed.status === 'string'
              ? parsed.status
              : typeof parsed.status?.state === 'string'
                ? parsed.status.state
                : parsed.reason;
          return { ok: true, status: st, raw: trimmed };
        } catch {
          // ignore parse error
        }
      }
      return { ok: true, raw: trimmed };
    } catch (err) {
      return { ok: false, raw: (err as Error).message };
    }
  }

  async sendMessage(
    herdrId: string,
    message: string,
    fallback?: {
      provider: ProviderId;
      sessionId?: string;
      role?: string;
      ptyRecipe?: string;
      headlessMessage?: string;
      model: string;
      effort?: string;
      cwd: string;
      allowPermissions?: boolean;
      addDirs?: string[];
      saveImage?: SaveImage;
      onActivity?: (activity: RunActivityItem) => void;
    }
  ): Promise<{
    simulated: boolean;
    deliveredVia: 'hc-pty' | 'headless' | 'simulated';
    output: string;
    needsApproval?: boolean;
    durationMs: number;
    activities: RunActivityItem[];
    hcTurn?: number;
    hcStatus?: string;
  }> {
    const startedAt = Date.now();
    const activities: RunActivityItem[] = [];
    const activityMap = new Map<string, RunActivityItem>();

    const upsertActivity = (item: RunActivityItem) => {
      const existing = activityMap.get(item.id);
      const merged: RunActivityItem = existing ? { ...existing, ...item } : item;
      activityMap.set(item.id, merged);
      const idx = activities.findIndex((a) => a.id === merged.id);
      if (idx >= 0) activities[idx] = merged;
      else activities.push(merged);
      fallback?.onActivity?.(merged);
    };

    const startup = this.claudeStartups.get(herdrId);
    if (startup || fallback?.provider === 'claude') {
      // An early message can arrive before Claude has painted the warning.
      const accepted = await this.acceptClaudeBypassPromptIfPresent(herdrId);
      if (!accepted && startup) {
        await startup;
        await this.acceptClaudeBypassPromptIfPresent(herdrId);
      }
    }

    // Sending to a recovered shell would run the message as shell commands.
    if ((await this.getTerminal(herdrId, { timeout: 5_000, inspectPrompt: false }))?.reason === 'lost') {
      throw new Error(LOST_AGENT_ERROR);
    }

    try {
      // Interactive credentials must never carry over to the headless fallback.
      const interactive = fallback?.ptyRecipe ? fallback.ptyRecipe + '\n\n' + message : message;
      const { stdout } = await execFileAsync(this.bin, ['send', '--json', herdrId, interactive], {
        timeout: 10_000,
        env: buildHcEnv(),
      });
      let hcTurn: number | undefined;
      let hcStatus: string | undefined;
      const trimmed = stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as { turn?: unknown; status?: unknown };
          if (typeof parsed.turn === 'number') hcTurn = parsed.turn;
          if (typeof parsed.status === 'string') hcStatus = parsed.status;
        } catch {
          // ignore
        }
      }
      return {
        simulated: false,
        deliveredVia: 'hc-pty',
        output: '',
        durationMs: Date.now() - startedAt,
        activities,
        hcTurn,
        hcStatus,
      };
    } catch {
      // A timeout or refusal is not evidence that the PTY disappeared.
      const snapshot = await this.listTerminals(true, true).catch(() => null);
      if (!snapshot || snapshot.some(t => !t?.address)) {
        throw new Error('hc send failed. Could not verify terminal status. Check the terminal before retrying.');
      }
      const terminal = snapshot.find(t => t.address === herdrId);
      if (terminal && terminal.state !== 'finished') {
        throw new Error(mapHcTerminalStatus(terminal) === 'blocked'
          ? 'hc send failed. The agent is waiting for your answer in the terminal.'
          : 'hc send failed or timed out. Check the live terminal for a permission prompt or unfinished draft.');
      }
      if (!fallback) {
        return {
          simulated: true,
          deliveredVia: 'simulated',
          output: `[herdr-core offline] hc send ${herdrId}: ${message}`,
          durationMs: Date.now() - startedAt,
          activities,
        };
      }

      // Direct headless CLI fallback with live NDJSON streaming for agy & claude
      const resolvedCwd = expandHome(fallback.cwd);
      const launch = fallback.sessionId ? await this.sessionLaunch?.(fallback.sessionId, fallback.provider, fallback.role) : undefined;
      if (launch?.remoteProject && fallback.provider === 'codex') {
        throw new Error('Headless Codex cannot request SSH approval. Restart the interactive agent or choose another provider.');
      }
      const cwd = launch?.cwd ?? (fs.existsSync(resolvedCwd) ? resolvedCwd : process.cwd());
      const prompt = fallback.headlessMessage ?? message;
      const mcp = buildMcpLaunch({ provider: fallback.provider, sessionId: fallback.sessionId, headless: true },
        this.mcpLauncher);
      const { cmd, args, streamMode } = providerToHeadlessArgs(
        fallback.provider,
        fallback.model,
        launch?.brief ? launch.brief + '\n\n' + prompt : prompt,
        Boolean(fallback.allowPermissions),
        fallback.addDirs || [],
        fallback.effort,
        this.probedEffortLaunch?.(fallback.provider, fallback.model, fallback.effort, 'run'),
        mcp,
      );

      return await new Promise<Awaited<ReturnType<HerdrCoreBridge['sendMessage']>>>((resolve) => {
        const child = spawn(cmd, args, {
          cwd,
          env: domainEnv(fallback.sessionId ? this.sessionDomain?.(fallback.sessionId) : undefined,
            { ...process.env, PATH: `${process.env.HOME || '/root'}/.local/bin:${process.env.PATH || ''}` }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdoutBuf = '';
        let plainStdout = '';
        let stderrAll = '';
        let finalResponseText = '';
        const media = new Set<string>();
        const collectImages = (value: unknown, tool = false) => {
          const markdown = (tool ? toolImages : imageMarkdown)(value, fallback.saveImage);
          if (markdown) media.add(markdown);
          return markdown;
        };
        let needsApproval = false;
        let settled = false;

        const timer = setTimeout(() => {
          if (!settled) {
            child.kill('SIGTERM');
          }
        }, 600_000);

        const handleJsonLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line) return;

          if (streamMode === 'plain' || !line.startsWith('{')) {
            plainStdout += (plainStdout ? '\n' : '') + rawLine;
            if (/required the "[^"]+" permission|headless mode cannot prompt/i.test(line)) {
              needsApproval = true;
            }
            return;
          }

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(compactImages(line, fallback.saveImage)) as Record<string, unknown>;
          } catch {
            plainStdout += (plainStdout ? '\n' : '') + rawLine;
            if (/required the "[^"]+" permission|headless mode cannot prompt/i.test(line)) {
              needsApproval = true;
            }
            return;
          }

          // ---- agy stream-json format ----
          if (streamMode === 'agy-json') {
            const ev = parsed.event;
            if (ev === 'step_update' && parsed.step_update && typeof parsed.step_update === 'object') {
              const su = parsed.step_update as Record<string, unknown>;
              const stepIdx = String(su.step_index ?? activities.length);
              const stepType = String(su.step_type ?? '');
              const state = String(su.state ?? '');
              const durationSec = typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined;

              if (stepType === 'tool') {
                const toolInfo = (su.tool_info && typeof su.tool_info === 'object'
                  ? su.tool_info
                  : {}) as Record<string, unknown>;
                const toolName = String(su.tool_name || toolInfo.name || 'tool');
                const params = (toolInfo.parameters && typeof toolInfo.parameters === 'object'
                  ? toolInfo.parameters
                  : {}) as Record<string, unknown>;
                const desc = describeToolCall(toolName, params, fallback.provider, cwd);
                const actId = `step-${stepIdx}`;
                const prev = activityMap.get(actId);
                const now = Date.now();
                const status: RunActivityItem['status'] =
                  state === 'ERROR' ? 'error' : state === 'DONE' ? 'done' : 'running';
                const errObj =
                  toolInfo.error && typeof toolInfo.error === 'object'
                    ? (toolInfo.error as Record<string, unknown>)
                    : null;
                const rawResult = toolInfo.result ?? toolInfo.output ?? su.output;
                const images = collectImages(rawResult, true);
                const outInfo = rawResult !== undefined ? summarizeToolOutput(images || rawResult) : {};
                const parsedDiff =
                  desc.diff ??
                  prev?.diff ??
                  (typeof outInfo.outputFull === 'string'
                    ? parseUnifiedDiff(outInfo.outputFull, desc.target || 'diff')
                    : typeof outInfo.outputPreview === 'string'
                      ? parseUnifiedDiff(outInfo.outputPreview, desc.target || 'diff')
                      : undefined);
                upsertActivity({
                  id: actId,
                  ...desc,
                  diff: parsedDiff,
                  outputPreview: errObj?.message
                    ? String(errObj.message)
                    : desc.outputPreview || outInfo.outputPreview || prev?.outputPreview,
                  outputFull: outInfo.outputFull ?? prev?.outputFull,
                  outputLineCount: outInfo.outputLineCount ?? prev?.outputLineCount,
                  detail: errObj?.message ? String(errObj.message) : desc.detail,
                  status,
                  startedAt: prev?.startedAt ?? now,
                  finishedAt: status !== 'running' ? now : undefined,
                  durationMs:
                    durationSec !== undefined
                      ? Math.round(durationSec * 1000)
                      : status !== 'running' && prev
                        ? now - prev.startedAt
                        : undefined,
                });
              }
            } else if (ev === 'result' && parsed.result && typeof parsed.result === 'object') {
              const res = parsed.result as Record<string, unknown>;
              collectImages(res.response);
              if (typeof res.response === 'string' && res.response.trim()) {
                finalResponseText = res.response.trim();
              }
              if (Array.isArray(res.denied_actions) && res.denied_actions.length > 0) {
                needsApproval = true;
              }
            }
            return;
          }

          // ---- claude stream-json format ----
          if (streamMode === 'claude-json') {
            const type = parsed.type;
            if (type === 'assistant' && parsed.message && typeof parsed.message === 'object') {
              const msg = parsed.message as Record<string, unknown>;
              const content = Array.isArray(msg.content) ? msg.content : [];
              for (const block of content) {
                if (!block || typeof block !== 'object') continue;
                const b = block as Record<string, unknown>;
                collectImages(b);
                if (b.type === 'tool_use') {
                  const id = String(b.id || `tool-${activities.length}`);
                  const name = String(b.name || 'tool');
                  const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>;
                  const desc = describeToolCall(name, input, fallback.provider, cwd);
                  upsertActivity({
                    id,
                    ...desc,
                    status: 'running',
                    startedAt: Date.now(),
                  });
                } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
                  finalResponseText = b.text.trim();
                }
              }
            } else if (type === 'user' && parsed.message && typeof parsed.message === 'object') {
              const msg = parsed.message as Record<string, unknown>;
              const content = Array.isArray(msg.content) ? msg.content : [];
              for (const block of content) {
                if (!block || typeof block !== 'object') continue;
                const b = block as Record<string, unknown>;
                if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
                  collectImages(b.content, true);
                  const prev = activityMap.get(b.tool_use_id);
                  if (prev) {
                    const now = Date.now();
                    const outInfo = b.content !== undefined ? summarizeToolOutput(b.content) : {};
                    const parsedDiff =
                      prev.diff ??
                      (typeof outInfo.outputFull === 'string'
                        ? parseUnifiedDiff(outInfo.outputFull, prev.target || 'diff')
                        : typeof outInfo.outputPreview === 'string'
                          ? parseUnifiedDiff(outInfo.outputPreview, prev.target || 'diff')
                          : undefined);
                    upsertActivity({
                      ...prev,
                      diff: parsedDiff,
                      outputPreview: prev.outputPreview || outInfo.outputPreview,
                      outputFull: outInfo.outputFull ?? prev.outputFull,
                      outputLineCount: outInfo.outputLineCount ?? prev.outputLineCount,
                      status: b.is_error ? 'error' : 'done',
                      finishedAt: now,
                      durationMs: now - prev.startedAt,
                    });
                  }
                }
              }
            } else if (type === 'result') {
              if (typeof parsed.result === 'string' && parsed.result.trim()) {
                finalResponseText = parsed.result.trim();
              }
            }
          }
        };

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutBuf += chunk.toString('utf8');
          let nl = stdoutBuf.indexOf('\n');
          while (nl !== -1) {
            const line = stdoutBuf.slice(0, nl);
            stdoutBuf = stdoutBuf.slice(nl + 1);
            handleJsonLine(line);
            nl = stdoutBuf.indexOf('\n');
          }
        });

        child.stderr.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderrAll += text;
          if (/required the "[^"]+" permission|headless mode cannot prompt/i.test(text)) {
            needsApproval = true;
          }
        });

        const finish = (code: number | null, signal: NodeJS.Signals | null, spawnErr?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);

          // Mark any dangling running activities as done
          const now = Date.now();
          for (const act of activities) {
            if (act.status === 'running') {
              upsertActivity({
                ...act,
                status: code === 0 || code === null ? 'done' : 'error',
                finishedAt: now,
                durationMs: now - act.startedAt,
              });
            }
          }

          const durationMs = now - startedAt;
          if (spawnErr) {
            resolve({
              simulated: true,
              deliveredVia: 'simulated',
              output: `CLI error (${cmd}): ${spawnErr.message}`,
              needsApproval,
              durationMs,
              activities,
            });
            return;
          }

          const response = compactImages(finalResponseText || plainStdout || stderrAll, fallback.saveImage);
          const output = [response, ...media].filter(Boolean).join('\n\n').trim() || '(no output)';
          const permissionDenied =
            needsApproval || /required the "[^"]+" permission|headless mode cannot prompt/i.test(output);

          if (code !== 0 && !finalResponseText && !permissionDenied) {
            resolve({
              simulated: true,
              deliveredVia: 'simulated',
              output: `CLI error (${cmd}${signal ? `, killed:${signal}` : code ? `, code:${code}` : ''}): ${output}`,
              needsApproval: permissionDenied,
              durationMs,
              activities,
            });
            return;
          }

          resolve({
            simulated: false,
            deliveredVia: 'headless',
            output,
            needsApproval: permissionDenied,
            durationMs,
            activities,
          });
        };

        child.on('error', (err) => finish(1, null, err));
        child.on('close', (code, signal) => finish(code, signal));
      }).finally(mcp.cleanup);
    }
  }

  async listAgents(): Promise<string> {
    try {
      const { stdout } = await execFileAsync(this.bin, ['ls'], { timeout: 5_000, env: buildHcEnv() });
      return stdout;
    } catch {
      return 'herdr-core (`hc`) binary not found on PATH — using direct CLI fallback.';
    }
  }
}

function isTrailingTuiChromeLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^[─━═\-_=·•╭╮╰╯│┌┐└┘]{4,}$/.test(t)) return true;
  if (/^[>❯›$%]\s*$/.test(t)) return true;
  if (/^(└\s*)?Tip:\s/i.test(t)) return true;
  if (/^\[hc\]\s+incomplete:/i.test(t)) return true;
  if (
    /\b(esc to cancel|accept-edits|shift\+tab|ctrl\+c to exit|\? for shortcuts|enter to confirm|enter to select|use ↑\/↓|arrow keys|tab amend|ctrl\+g edit)\b/i.test(
      t
    ) ||
    /↑\/↓\s*(navigate|move|select)/i.test(t)
  ) {
    return true;
  }
  return false;
}

function isNumberedChoiceLine(line: string): boolean {
  const t = line.replace(/^[│┃]\s*/, '').replace(/\s*[│┃]$/, '').trim();
  return /^[>❯›●○*\-\s]*[1-9][.)]\s+\S/.test(t);
}

function isInteractivePromptQuestionLine(line: string): boolean {
  const t = line.replace(/^[│┃]\s*/, '').replace(/\s*[│┃]$/, '').trim();
  if (!t) return false;
  return (
    /^(run this command|do you want to|would you like to|select an option)/i.test(t) ||
    (/^(allow|approve|confirm|proceed)\b/i.test(t) && /\?\s*$/.test(t)) ||
    /\[[yYnN]\/[yYnN]\]\s*$/.test(t)
  );
}

function stripTrailingPermissionMenu(lines: string[]): string[] {
  let end = lines.length;
  // Walk backwards over trailing numbered options (e.g. "❯ 1. Yes", "2. Always", "3. No").
  let choiceCount = 0;
  let scan = end - 1;
  while (scan >= 0) {
    const raw = lines[scan];
    if (isTrailingTuiChromeLine(raw)) {
      scan -= 1;
      continue;
    }
    if (isNumberedChoiceLine(raw)) {
      choiceCount += 1;
      scan -= 1;
      continue;
    }
    break;
  }
  if (choiceCount >= 2) {
    end = scan + 1;
    // Also strip the prompt question line immediately above the numbered choices (e.g. "Run this command?").
    while (end > 0 && isTrailingTuiChromeLine(lines[end - 1])) {
      end -= 1;
    }
    if (end > 0 && (isInteractivePromptQuestionLine(lines[end - 1]) || /\?\s*$/.test(lines[end - 1].trim()))) {
      end -= 1;
    }
  } else {
    // Even without numbered choices, strip a standalone trailing [y/N] or "Run this command?" line.
    while (end > 0 && isTrailingTuiChromeLine(lines[end - 1])) {
      end -= 1;
    }
    if (end > 0 && isInteractivePromptQuestionLine(lines[end - 1])) {
      end -= 1;
    }
  }
  return lines.slice(0, end);
}

function stripTrailingTuiChrome(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && isTrailingTuiChromeLine(lines[end - 1])) {
    end -= 1;
  }
  return stripTrailingPermissionMenu(lines.slice(0, end));
}

/**
 * Formats a concise Stream notice when a PTY agent is blocked on permission/attention:
 * keeps the permission brief/details (e.g., command or tool summary) while omitting
 * raw interactive option menus (e.g., "Run this command? 1. 2. 3.").
 */
export function formatBlockedStreamNotice(extracted: string, statusMsg?: string): string {
  const cleanStatus = (statusMsg || '').replace(/\s+/g, ' ').trim();
  const hasUsableStatus = Boolean(
    cleanStatus && !isNumberedChoiceLine(cleanStatus) && !isInteractivePromptQuestionLine(cleanStatus)
  );

  // Strip trailing TUI chrome and interactive selection menus from the extracted PTY snapshot.
  const strippedLines = stripTrailingTuiChrome(
    extracted
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.replace(/^[│┃]\s?/, '').replace(/\s?[│┃]$/, ''))
  );

  const filteredLines = strippedLines.filter((raw) => {
    const t = raw.trim();
    if (!t) return false;
    if (isTrailingTuiChromeLine(t) || isNumberedChoiceLine(t) || isInteractivePromptQuestionLine(t)) {
      return false;
    }
    return true;
  });

  // Prefer the permission header + its following brief/detail lines from the PTY screen.
  const permIdx = filteredLines.findIndex((l) =>
    /\b(requesting permission|permission required|needs permission|approval required|waiting for approval)\b/i.test(l)
  );
  if (permIdx >= 0) {
    const permBlock = filteredLines.slice(permIdx, permIdx + 12);
    const header = permBlock[0].trim();
    const details = permBlock.slice(1).map((l) => l.trimEnd());
    if (details.length > 0) {
      return [header, ...details].join('\n');
    }
    // If the header is a bare label like "Requesting permission for:" with no following lines,
    // append statusMsg so the user still sees what permission is being requested.
    if (hasUsableStatus) {
      return header.endsWith(':') ? `${header}\n${cleanStatus}` : `${header}: ${cleanStatus}`;
    }
    return header;
  }

  if (hasUsableStatus) {
    if (/^(requesting permission|permission|waiting for|needs attention|approval|approve\b)/i.test(cleanStatus)) {
      return cleanStatus;
    }
    return `Requesting permission: ${cleanStatus}`;
  }

  const fallbackPermLine = filteredLines.find((l) => /\b(permission|approval)\b/i.test(l));
  if (fallbackPermLine) return fallbackPermLine.trim();

  return 'Requesting permission…';
}

/**
 * Extracts the assistant's newly printed turn output from plain-text `hc read` snapshots
 * taken before and after `hc send`, stripping the TUI's bottom input/status chrome.
 */
export function extractPtyTurnOutput(beforeText: string, afterText: string, promptText: string): string {
  const afterLines = stripTrailingTuiChrome(afterText.replace(/\r\n/g, '\n').split('\n'));
  if (afterLines.length === 0) return '';

  const beforeLines = stripTrailingTuiChrome(beforeText.replace(/\r\n/g, '\n').split('\n'));
  let startIdx = -1;

  // Prefer anchoring right after the user's prompt echo in the terminal output.
  const promptLines = promptText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (promptLines.length > 0) {
    const firstNeedle = promptLines[0].slice(0, 48);
    const lastNeedle = promptLines[promptLines.length - 1].slice(0, 48);
    for (let i = afterLines.length - 1; i >= 0; i -= 1) {
      if (afterLines[i].includes(lastNeedle)) {
        // Verify the first prompt line is nearby above (or same line).
        const windowStart = Math.max(0, i - Math.max(promptLines.length * 3, 8));
        const hasFirst = afterLines.slice(windowStart, i + 1).some((l) => l.includes(firstNeedle));
        if (hasFirst) {
          startIdx = i + 1;
          break;
        }
      }
    }
  }

  // Fallback: find the last overlapping anchor from the pre-send screen.
  if (startIdx < 0 && beforeLines.length > 0) {
    const nonEmptyBefore = beforeLines.filter((l) => l.trim().length > 0);
    const tail = nonEmptyBefore.slice(-6);
    for (let k = tail.length - 1; k >= 0; k -= 1) {
      const anchor = tail[k].trim();
      if (anchor.length < 4) continue;
      for (let i = afterLines.length - 1; i >= 0; i -= 1) {
        if (afterLines[i].trim() === anchor) {
          startIdx = i + 1;
          break;
        }
      }
      if (startIdx >= 0) break;
    }
  }

  let slice = startIdx >= 0 ? afterLines.slice(startIdx) : afterLines.slice(-40);
  // Trim leading/trailing blank or horizontal-rule lines.
  while (slice.length > 0 && (!slice[0].trim() || /^[─━═\-_=]{6,}$/.test(slice[0].trim()))) {
    slice = slice.slice(1);
  }
  while (slice.length > 0 && !slice[slice.length - 1].trim()) {
    slice = slice.slice(0, -1);
  }
  return slice.join('\n').trim();
}
