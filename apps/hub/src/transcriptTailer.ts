import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderId, RunActivityDiff, RunActivityDiffLine, RunActivityItem } from './types.js';

export interface StructuredStreamBlock {
  id: string;
  kind: 'prompt' | 'run';
  runId?: string;
  createdAt?: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  status?: 'running' | 'done' | 'error';
  activities?: RunActivityItem[];
  text?: string;
  outputTokens?: number;
  /** Background commands/agents started by the lead that have not reported back. */
  pendingTasks?: string[];
}

function truncateWithEllipsis(raw: string, maxLen: number): string {
  const s = raw.trim();
  if (s.length <= maxLen) return s;
  const slice = s.slice(0, maxLen).trimEnd();
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > maxLen * 0.65 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,:;.\-_]+$/, '')}…`;
}

/** Hides what was added around the user's words: paste wrappers and the hub's delegation brief. */
function stripDelegationBrief(raw: string): string {
  const unwrapped = raw.replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g, '$2');
  return unwrapped.replace(/<niu-delegation-policy>[\s\S]*?<\/niu-delegation-policy>\s*/gi, '').trim();
}

function stripUserRequestTags(raw: string): string {
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  const body = (m ? m[1] : raw).trim();
  return stripDelegationBrief(body).replace(/\n*<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
}

/** Antigravity stores string arguments JSON-encoded (`"a\\nb"`). */
function decodeArg(v: string): string {
  const s = v.trim();
  if (!s.startsWith('"') || !s.endsWith('"')) return v;
  try {
    const parsed: unknown = JSON.parse(s);
    return typeof parsed === 'string' ? parsed : v;
  } catch {
    return s.slice(1, -1);
  }
}

/** Diff for an Antigravity edit, built from its arguments since the result only reports line counts. */
function agyDiff(args: Record<string, unknown>, result: string): RunActivityDiff | undefined {
  const text = (v: unknown) => (typeof v === 'string' ? decodeArg(v) : '');
  const filePath = text(args.Path);
  let edits: Array<{ Target?: string; Replacement?: string }> = [];
  if (typeof args.Edits === 'string') {
    try {
      const parsed: unknown = JSON.parse(args.Edits);
      if (Array.isArray(parsed)) edits = parsed;
    } catch {
      return undefined; // truncated in the transcript
    }
  } else if (args.Target !== undefined) {
    edits = [{ Target: text(args.Target), Replacement: text(args.Replacement) }];
  } else if (args.Content !== undefined) {
    edits = [{ Target: '', Replacement: text(args.Content) }];
  }
  if (!filePath || edits.length === 0) return undefined;

  const start = edits.length === 1 ? Number(/starting at line (\d+)/.exec(result)?.[1] || 1) : 1;
  const split = (v = '') => (v ? v.replace(/\n$/, '').split('\n') : []);
  const lines: RunActivityDiffLine[] = [];
  let additions = 0;
  let removals = 0;
  for (const edit of edits) {
    const before = split(edit.Target);
    const after = split(edit.Replacement);
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
    lines.push({ kind: 'hunk', text: '@@' });
    for (let i = Math.max(0, head - 3); i < head; i++) {
      lines.push({ kind: 'ctx', oldLine: start + i, newLine: start + i, text: before[i] });
    }
    before.slice(head, before.length - tail).forEach((l, i) => {
      removals++;
      lines.push({ kind: 'del', oldLine: start + head + i, text: l });
    });
    after.slice(head, after.length - tail).forEach((l, i) => {
      additions++;
      lines.push({ kind: 'add', newLine: start + head + i, text: l });
    });
    for (let i = 0; i < Math.min(3, tail); i++) {
      const at = after.length - tail + i;
      lines.push({ kind: 'ctx', oldLine: start + before.length - tail + i, newLine: start + at, text: after[at] });
    }
  }
  return { filePath, additions, removals, lines: lines.slice(0, MAX_DIFF_LINES), truncated: lines.length > MAX_DIFF_LINES };
}

function normalizeToolActivity(
  id: string,
  name: string,
  args: Record<string, unknown>,
  startedAt: number,
  done: boolean,
  cwd = ''
): RunActivityItem {
  const lower = name.toLowerCase();
  const str = (k: string) => {
    const v = args[k];
    if (typeof v !== 'string') return '';
    return decodeArg(v).trim();
  };
  const filePath = str('Path') || str('file_path') || str('path') || str('TargetFile') || str('AbsolutePath');
  const cmd = str('CommandLine') || str('command') || str('cmd');
  const summary = str('toolSummary') || str('description') || str('pattern') || str('query');
  const pattern = str('pattern') || str('Query');
  const searchRoot = str('path') || str('SearchPath');

  let toolVerb = name;
  let target = filePath || summary || '';
  let checklist = '';
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    toolVerb = `${mcp[1]} · ${mcp[2]}`;
  } else if (name === 'TodoWrite' || name === 'update_steps') {
    let list: unknown = args.todos ?? args.steps;
    if (typeof list === 'string') {
      try {
        list = JSON.parse(list);
      } catch {
        list = [];
      }
    }
    const todos = Array.isArray(list) ? (list as Array<{ content?: string; title?: string; status?: string }>) : [];
    toolVerb = 'Tasks';
    target = `${todos.filter((t) => t.status === 'completed').length}/${todos.length} done`;
    checklist = todos
      .map((t) => `${t.status === 'completed' ? '☒' : t.status === 'in_progress' ? '◐' : '☐'} ${t.content || t.title || ''}`)
      .join('\n');
  } else if (name === 'TaskCreate' || name === 'TaskUpdate') {
    toolVerb = name;
    target = str('subject') || [str('taskId') && `#${str('taskId')}`, str('status')].filter(Boolean).join(' → ');
  } else if (name === 'Agent' || name === 'Task') {
    toolVerb = 'Agent';
    target = summary;
  } else if (lower.includes('read') || lower === 'view_file') {
    toolVerb = 'Read';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('edit') || lower.includes('replace')) {
    toolVerb = 'Update';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('write')) {
    toolVerb = 'Write';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('run_command') || lower === 'bash') {
    toolVerb = 'Bash';
    target = summary || truncateWithEllipsis(cmd, 90);
  } else if (lower.includes('grep') || lower.includes('glob') || lower.includes('search')) {
    toolVerb = 'Search';
    target = summary || str('Query') || str('pattern');
  }

  let headArg = target;
  if (toolVerb === 'Bash') headArg = cmd || summary;
  else if (toolVerb === 'Read' || toolVerb === 'Write' || toolVerb === 'Update') headArg = shortPath(filePath, cwd) || target;
  else if (toolVerb === 'Search' && pattern) {
    headArg = `pattern: "${pattern}"${searchRoot ? `, path: "${shortPath(searchRoot, cwd)}"` : ''}`;
  } else if (name === 'Skill') headArg = str('skill');
  else if (toolVerb === 'Agent') headArg = str('description') || summary;

  return {
    id,
    kind: 'tool',
    headArg,
    // Agent rows already headline their description.
    description: toolVerb === 'Agent' ? undefined : str('description') || str('toolSummary') || undefined,
    label: target ? `${toolVerb} ${target}` : toolVerb,
    toolVerb,
    command: cmd ? cmd.slice(0, 4000) : undefined,
    target: filePath || target || undefined,
    detail: filePath || cmd || summary || undefined,
    status: done ? 'done' : 'running',
    startedAt,
    ...(checklist ? { outputPreview: checklist, outputFull: checklist } : {}),
  };
}

/** Path as the TUI shows it: relative to the working directory, else under `~`. */
function shortPath(file: string, cwd: string): string {
  if (cwd && file.startsWith(`${cwd}/`)) return file.slice(cwd.length + 1);
  const home = os.homedir();
  return file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

function parseIsoMs(v: unknown, fallback: number): number {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return fallback;
}

/**
 * Marker prepended to every hub-internal one-shot prompt (session summary, commit message, …).
 * Those `agy -p` / `claude -p` runs write their own conversation transcripts into the same
 * project, so the lead transcript lookup must skip them.
 */
export const INTERNAL_PROMPT_MARKER = '[niu-internal]';

// agy JSONL: `<USER_REQUEST>\n[niu-internal]…` (literal backslash-n); claude JSONL: `"content":"[niu-internal]…`.
const INTERNAL_PROMPT_RE =
  /(?:USER_REQUEST>(?:\\n|\s)*|"content":\s*")(?:\[niu-internal\]|Summarize what this software\/work session|Generate a single Conventional Commit message)/;

function isInternalTranscript(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(8192);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return INTERNAL_PROMPT_RE.test(buf.slice(0, n).toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function headMentionsCwd(file: string, needle: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(16384);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.slice(0, n).toString('utf8').includes(needle);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * Newest transcript for a lead. `since` (the hub session's creation time) keeps a new session from
 * showing an earlier session's trace in the same folder before its own transcript file exists.
 */
export function findActiveTranscriptFile(provider: ProviderId, cwd?: string, since = 0): string | null {
  const startedInSession = (st: fs.Stats) => (st.birthtimeMs || st.mtimeMs) >= since;
  try {
    if (provider === 'gemini-neon') {
      const brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
      if (!fs.existsSync(brainDir)) return null;
      const candidates: Array<{ file: string; mtimeMs: number }> = [];
      for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const f = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(f)) continue;
        const st = fs.statSync(f);
        if (st.size > 0 && startedInSession(st)) candidates.push({ file: f, mtimeMs: st.mtimeMs });
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      // Skip hub-internal one-shot conversations (session summary, commit message, …).
      const real = candidates.filter((c) => !isInternalTranscript(c.file));
      if (cwd && real.length > 1) {
        // Prefer the newest conversation that belongs to this lead's project folder.
        const needle = cwd.replace(/^~/, os.homedir());
        for (const c of real.slice(0, 25)) {
          if (headMentionsCwd(c.file, needle)) return c.file;
        }
      }
      return real[0]?.file || null;
    }

    if (provider === 'claude') {
      const projRoot = path.join(os.homedir(), '.claude', 'projects');
      if (!fs.existsSync(projRoot)) return null;
      const searchDirs: string[] = [];
      if (cwd) {
        const abs = cwd.replace(/^~/, os.homedir());
        const encoded = abs.replace(/[^a-zA-Z0-9]/g, '-');
        const exact = path.join(projRoot, encoded);
        if (fs.existsSync(exact)) searchDirs.push(exact);
      }
      // Only without a cwd: another project's transcript is never a stand-in for a missing one.
      if (!cwd) {
        for (const entry of fs.readdirSync(projRoot, { withFileTypes: true })) {
          if (entry.isDirectory()) searchDirs.push(path.join(projRoot, entry.name));
        }
      }
      const candidates: Array<{ file: string; mtimeMs: number }> = [];
      for (const dir of searchDirs) {
        try {
          for (const f of fs.readdirSync(dir)) {
            if (!f.endsWith('.jsonl')) continue;
            const full = path.join(dir, f);
            const st = fs.statSync(full);
            if (st.size > 0 && startedInSession(st)) candidates.push({ file: full, mtimeMs: st.mtimeMs });
          }
        } catch {
          // ignore
        }
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const c of candidates.slice(0, 25)) {
        if (!isInternalTranscript(c.file)) return c.file;
      }
      return null;
    }
  } catch {
    // ignore fs errors
  }
  return null;
}

const MAX_OUTPUT_CHARS = 4000;
const MAX_DIFF_LINES = 200;
/** A run with no end marker is treated as finished once its transcript has been quiet this long. */
const STALE_RUN_MS = 10 * 60_000;

function setOutput(act: RunActivityItem, raw: string) {
  const text = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\s+$/, '');
  if (!text.trim()) return;
  act.outputLineCount = text.split('\n').length;
  act.outputPreview = text.slice(0, 400);
  act.outputFull = text.slice(0, MAX_OUTPUT_CHARS);
}

/** Turns a transcript into prompt/run blocks, keeping commentary, thinking and tools in order. */
function createBlockBuilder(prefix: string) {
  const blocks: StructuredStreamBlock[] = [];
  let run: StructuredStreamBlock | null = null;

  const finish = (ts: number) => {
    if (!run) return;
    run.status = 'done';
    run.finishedAt = ts;
    run.durationMs = Math.max(0, ts - (run.startedAt || ts));
    for (const a of run.activities!) if (a.status === 'running') a.status = 'done';
    run = null;
  };
  const current = (key: number | string, ts: number) => {
    if (!run) {
      const id = `${prefix}-run-${key}`;
      run = { id, kind: 'run', runId: id, startedAt: ts, status: 'running', activities: [] };
      blocks.push(run);
    }
    return run;
  };
  const add = (key: number | string, ts: number, act: RunActivityItem) => {
    current(key, ts).activities!.push(act);
  };

  return {
    finish,
    add,
    /** Adds one API message's output tokens to the running turn. */
    tokens(key: number | string, ts: number, n: number) {
      const r = current(key, ts);
      r.outputTokens = (r.outputTokens || 0) + n;
    },
    /** Claude Code records the exact turn length after the turn has ended. */
    turnDuration(ms: number) {
      const last = [...blocks].reverse().find((b) => b.kind === 'run');
      if (last) last.durationMs = ms;
    },
    prompt(key: number | string, ts: number, text: string) {
      finish(ts);
      blocks.push({ id: `${prefix}-prompt-${key}`, kind: 'prompt', createdAt: ts, text });
      current(key, ts);
    },
    say(key: number | string, ts: number, text: string) {
      const r = current(key, ts);
      r.text = r.text ? `${r.text}\n\n${text}` : text;
      add(key, ts, { id: `${prefix}-text-${key}`, kind: 'text', label: '', detail: text, status: 'done', startedAt: ts });
    },
    think(key: number | string, ts: number, thought: string) {
      add(key, ts, {
        id: `${prefix}-think-${key}`,
        kind: 'thinking',
        label: truncateWithEllipsis(thought.split('\n')[0], 120),
        detail: thought.slice(0, MAX_OUTPUT_CHARS),
        status: 'done',
        startedAt: ts,
      });
    },
    note(key: number | string, ts: number, label: string, status: 'done' | 'error' = 'done') {
      add(key, ts, { id: `${prefix}-note-${key}`, kind: 'status', label, status, startedAt: ts });
    },
    result(filePath: string, maxBlocks: number, pendingTasks: string[] = []) {
      const lastRun = [...blocks].reverse().find((b) => b.kind === 'run');
      if (lastRun && pendingTasks.length > 0) lastRun.pendingTasks = pendingTasks;
      if (run) {
        try {
          const { mtimeMs } = fs.statSync(filePath);
          if (Date.now() - mtimeMs > STALE_RUN_MS) finish(mtimeMs);
        } catch {
          // ignore
        }
      }
      // A prompt opens its run eagerly; drop ones that never produced anything and have ended.
      return blocks
        .filter((b) => b.kind !== 'run' || b.status === 'running' || b.pendingTasks || b.activities!.length > 0)
        .slice(-maxBlocks);
    },
  };
}

function readJsonl(filePath: string): Array<Record<string, unknown> | null> {
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        return null;
      }
    });
}

function parseAgyJsonl(filePath: string, maxBlocks: number): StructuredStreamBlock[] {
  const out = createBlockBuilder('agy');
  // Antigravity writes one GENERIC result per tool call, in call order.
  let pending: Array<{ act: RunActivityItem; args: Record<string, unknown> }> = [];
  const background = new Map<string, string>();

  readJsonl(filePath).forEach((rec, i) => {
    if (!rec) return;
    const type = String(rec.type || '');
    const key = typeof rec.step_index === 'number' ? rec.step_index : i;
    const ts = parseIsoMs(rec.created_at, Date.now());
    const content = typeof rec.content === 'string' ? rec.content.trim() : '';

    if (type === 'USER_INPUT') {
      const text = stripUserRequestTags(content);
      if (!text) return;
      pending = [];
      out.prompt(key, ts, text);
    } else if (type === 'PLANNER_RESPONSE') {
      const thinking = typeof rec.thinking === 'string' ? rec.thinking.trim() : '';
      if (thinking) out.think(key, ts, thinking);
      if (typeof rec.output_tokens === 'number') out.tokens(key, ts, rec.output_tokens);
      if (content) out.say(key, ts, content);
      const calls = Array.isArray(rec.tool_calls) ? (rec.tool_calls as Array<Record<string, unknown>>) : [];
      calls.forEach((tc, idx) => {
        const args = (tc.args && typeof tc.args === 'object' ? tc.args : {}) as Record<string, unknown>;
        const act = normalizeToolActivity(`agy-tool-${key}-${idx}`, String(tc.name || 'tool'), args, ts, false);
        out.add(key, ts, act);
        pending.push({ act, args });
      });
      if (content && calls.length === 0) out.finish(ts);
    } else if (type === 'SYSTEM_MESSAGE') {
      // Commands report `Task id "…" finished`; timers only name themselves as the sender.
      const done = /(?:Task id "([^"]+)" (?:finished|failed|was)|sender=([^\s]+\/task-\d+))/.exec(content);
      if (done) background.delete(done[1] || done[2]);
    } else if (type === 'GENERIC') {
      const call = pending[0];
      if (!call) return;
      const { act, args } = call;
      const body = content.replace(/^Created At:.*\n(Completed At:.*\n?)?/i, '').trim();
      const failed = rec.status === 'ERROR' || rec.status === 'CANCELED' || Number(rec.exit_code || 0) !== 0;
      const isEdit = act.toolVerb === 'Update' || act.toolVerb === 'Write';
      const diff = isEdit && !failed ? agyDiff(args, body) : undefined;
      if (diff) {
        act.diff = diff;
        act.resultSummary = body.split('\n')[0];
      } else if (act.toolVerb !== 'Tasks' || failed) {
        setOutput(act, body);
      }
      const taskId = /background task with task id: (\S+)/.exec(body)?.[1];
      if (taskId) background.set(taskId, truncateWithEllipsis((act.command || act.detail || act.label).split('\n')[0], 60));
      // RUNNING means the call moved to the background; this is still its only inline result.
      pending.shift();
      act.status = failed ? 'error' : 'done';
      act.finishedAt = ts;
    }
  });

  return out.result(filePath, maxBlocks, [...background.values()]);
}

/** Diff for Claude Code's Edit/Write results (`toolUseResult`). */
function claudeDiff(res: Record<string, unknown>): RunActivityDiff | undefined {
  const filePath = typeof res.filePath === 'string' ? res.filePath : '';
  if (!filePath) return undefined;
  const lines: RunActivityDiffLine[] = [];
  let additions = 0;
  let removals = 0;
  const hunks = Array.isArray(res.structuredPatch)
    ? (res.structuredPatch as Array<{ oldStart: number; newStart: number; lines: string[] }>)
    : [];
  for (const h of hunks) {
    let oldLine = h.oldStart;
    let newLine = h.newStart;
    lines.push({ kind: 'hunk', text: `@@ -${h.oldStart} +${h.newStart} @@` });
    for (const l of h.lines) {
      if (l.startsWith('+')) {
        additions++;
        lines.push({ kind: 'add', newLine: newLine++, text: l.slice(1) });
      } else if (l.startsWith('-')) {
        removals++;
        lines.push({ kind: 'del', oldLine: oldLine++, text: l.slice(1) });
      } else {
        lines.push({ kind: 'ctx', oldLine: oldLine++, newLine: newLine++, text: l.slice(1) });
      }
    }
  }
  // A newly created file has no patch, only its content.
  if (hunks.length === 0 && res.type === 'create' && typeof res.content === 'string') {
    res.content.replace(/\n$/, '').split('\n').forEach((text, i) => {
      additions++;
      lines.push({ kind: 'add', newLine: i + 1, text });
    });
  }
  if (lines.length === 0) return undefined;
  return { filePath, additions, removals, lines: lines.slice(0, MAX_DIFF_LINES), truncated: lines.length > MAX_DIFF_LINES };
}

function claudeToolResult(act: RunActivityItem, item: Record<string, unknown>, raw: unknown, cwd: string) {
  act.status = item.is_error ? 'error' : 'done';
  const res = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text =
    typeof item.content === 'string'
      ? item.content
      : Array.isArray(item.content)
        ? (item.content as Array<{ text?: string }>).map((c) => c.text || '').join('\n')
        : '';
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

  if (item.is_error) {
    setOutput(act, text);
    return;
  }

  // Shell commands can edit files; the TUI shows those diffs under the command.
  const bashFiles = (res.bashEditDiff as { files?: Array<Record<string, unknown>> } | undefined)?.files;
  if (Array.isArray(bashFiles)) {
    const diffs = bashFiles.map((file) => claudeDiff({ ...file, structuredPatch: file.hunks })).filter((d) => !!d);
    if (diffs.length > 0) act.diffs = diffs.map((d) => ({ ...d, filePath: shortPath(d.filePath, cwd) }));
  }

  const diff = claudeDiff(res);
  const file = res.file as { numLines?: number } | undefined;
  if (diff) {
    act.diff = diff;
    act.resultSummary =
      res.type === 'create'
        ? `Wrote ${diff.additions} lines to ${shortPath(diff.filePath, cwd)}`
        : `Updated ${shortPath(diff.filePath, cwd)} with ${diff.additions} additions and ${diff.removals} removals`;
  } else if (act.toolVerb === 'Read') {
    act.resultSummary = typeof file?.numLines === 'number' ? `Read ${file.numLines} lines` : 'Read';
  } else if (act.toolVerb === 'Search' && (num(res.numFiles) !== undefined || num(res.numLines) !== undefined)) {
    act.resultSummary = num(res.numLines) ? `Found ${res.numLines} lines` : `Found ${num(res.numFiles) ?? 0} files`;
    setOutput(act, text);
  } else if (act.toolVerb === 'Agent') {
    const uses = num(res.totalToolUseCount);
    act.resultSummary = res.isAsync ? 'Running in the background' : uses !== undefined ? `Done (${uses} tool uses)` : 'Done';
  } else if (typeof res.stdout === 'string') {
    if (res.backgroundTaskId) act.resultSummary = 'Running in the background';
    else if (res.interrupted) act.resultSummary = 'Interrupted';
    setOutput(act, [res.stdout, res.stderr].filter(Boolean).join('\n') || (act.diffs ? '' : '(No output)'));
  } else if (act.toolVerb !== 'Tasks') {
    setOutput(act, text);
  }
}

function parseClaudeJsonl(filePath: string, maxBlocks: number): StructuredStreamBlock[] {
  const out = createBlockBuilder('cc');
  const toolById = new Map<string, RunActivityItem>();
  const countedMessages = new Set<string>();
  const background = new Map<string, string>();
  let cwd = '';

  const userText = (key: number, ts: number, raw: string) => {
    const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!text) return;
    if (text.startsWith('[Request interrupted')) {
      out.note(key, ts, 'Interrupted by user', 'error');
      out.finish(ts);
    } else if (text.startsWith('<task-notification>')) {
      // Progress events share the tag; only a status means the task has ended.
      const taskId = /<task-id>([\s\S]*?)<\/task-id>/.exec(text)?.[1].trim();
      if (taskId && text.includes('<status>')) background.delete(taskId);
      out.note(key, ts, /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1].trim() || 'Background task update');
    } else if (text.startsWith('<local-command-')) {
      return;
    } else {
      const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1].trim();
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
      out.prompt(key, ts, command ? [command, args].filter(Boolean).join(' ') : stripDelegationBrief(text) || text);
    }
  };

  readJsonl(filePath).forEach((rec, i) => {
    if (!rec || rec.isSidechain || rec.isMeta) return;
    const type = String(rec.type || '');
    const ts = parseIsoMs(rec.timestamp, Date.now());
    if (typeof rec.cwd === 'string') cwd = rec.cwd;
    if (rec.subtype === 'turn_duration' && typeof rec.durationMs === 'number') {
      out.turnDuration(rec.durationMs);
      return;
    }

    // Messages typed (or sent by sub-agents) while Claude was busy are stored as attachments.
    const queued = rec.attachment as { type?: string; prompt?: unknown; commandMode?: string } | undefined;
    if (queued?.type === 'queued_command' && typeof queued.prompt === 'string') {
      userText(i, ts, queued.prompt);
      return;
    }

    const msg = (rec.message && typeof rec.message === 'object' ? rec.message : null) as Record<string, unknown> | null;
    if (!msg) return;
    const content = msg.content;
    const items = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];

    if (type === 'user') {
      if (rec.isCompactSummary) {
        out.note(i, ts, 'Conversation compacted');
      } else if (typeof content === 'string') {
        userText(i, ts, content);
      } else {
        for (const item of items) {
          if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
            const act = toolById.get(item.tool_use_id);
            if (!act) continue;
            claudeToolResult(act, item, rec.toolUseResult, cwd);
            act.finishedAt = ts;
            const res = (rec.toolUseResult || {}) as Record<string, unknown>;
            const started = res.backgroundTaskId || (res.isAsync ? res.agentId : undefined);
            if (typeof started === 'string') {
              const what = (act.toolVerb === 'Agent' ? act.headArg : act.detail) || act.label;
              background.set(started, truncateWithEllipsis(what.split('\n')[0], 60));
            }
            if (typeof res.task_id === 'string' && /stop/i.test(act.label)) background.delete(res.task_id);
          } else if (item.type === 'text' && typeof item.text === 'string') {
            userText(i, ts, item.text);
          }
        }
      }
    } else if (type === 'assistant') {
      // One API message spans several records that repeat its usage; count it once.
      const id = typeof msg.id === 'string' ? msg.id : '';
      const used = (msg.usage as { output_tokens?: number } | undefined)?.output_tokens;
      if (id && used && !countedMessages.has(id)) {
        countedMessages.add(id);
        out.tokens(i, ts, used);
      }
      items.forEach((item, idx) => {
        const key = `${i}-${idx}`;
        if (item.type === 'thinking' && typeof item.thinking === 'string' && item.thinking.trim()) {
          out.think(key, ts, item.thinking.trim());
        } else if (item.type === 'tool_use') {
          const tid = typeof item.id === 'string' ? item.id : `cc-tool-${key}`;
          const input = (item.input && typeof item.input === 'object' ? item.input : {}) as Record<string, unknown>;
          const act = normalizeToolActivity(tid, String(item.name || 'tool'), input, ts, false, cwd);
          out.add(key, ts, act);
          toolById.set(tid, act);
        } else if (item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          out.say(key, ts, item.text.trim());
        }
      });
      // Each content block is its own record, so only the stop reason tells that the turn is over.
      if (msg.stop_reason === 'end_turn' && items.some((c) => c.type === 'text')) out.finish(ts);
    }
  });

  return out.result(filePath, maxBlocks, [...background.values()]);
}

export function readRichAgentTranscript(
  provider: ProviderId,
  cwd?: string,
  maxBlocks = 40,
  since = 0
): { filePath: string | null; mtimeMs: number; blocks: StructuredStreamBlock[] } {
  const filePath = findActiveTranscriptFile(provider, cwd, since);
  if (!filePath) return { filePath: null, mtimeMs: 0, blocks: [] };
  try {
    const st = fs.statSync(filePath);
    const blocks =
      provider === 'claude'
        ? parseClaudeJsonl(filePath, maxBlocks)
        : parseAgyJsonl(filePath, maxBlocks);
    return { filePath, mtimeMs: st.mtimeMs, blocks };
  } catch {
    return { filePath, mtimeMs: 0, blocks: [] };
  }
}
