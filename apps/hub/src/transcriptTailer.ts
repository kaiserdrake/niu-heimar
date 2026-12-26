import { messageText, imageMarkdown, compactImages, toolImages, type SaveImage } from './traceImages.js';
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
  return unwrapped.replace(/<(niu-delegation-policy|niu-vault)>[\s\S]*?<\/\1>\s*/gi, '').trim();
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
 * Those `agy -p` / `claude -p` runs write their own transcripts into the same project folder,
 * which is one reason transcripts are tied to a terminal's process rather than to the folder.
 */
export const INTERNAL_PROMPT_MARKER = '[niu-internal]';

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

/** A run that has neither output nor anything pending is only shown while it is running. */
function keptBlock(b: StructuredStreamBlock): boolean {
  return b.kind !== 'run' || b.status === 'running' || Boolean(b.pendingTasks) || b.activities!.length > 0;
}

function finishRun(run: StructuredStreamBlock, ts: number): void {
  run.status = 'done';
  run.finishedAt = ts;
  run.durationMs = Math.max(0, ts - (run.startedAt || ts));
  for (const a of run.activities!) if (a.status === 'running') a.status = 'done';
}

/**
 * Closes a run whose transcript has gone quiet. This depends on the clock, not only on the file, so it is
 * applied on every read. The parsed blocks may be cached and are left as they are.
 */
function settleBlocks(parsed: StructuredStreamBlock[], mtimeMs: number, maxBlocks: number): StructuredStreamBlock[] {
  const open = parsed.at(-1);
  if (open?.kind !== 'run' || open.status !== 'running' || Date.now() - mtimeMs <= STALE_RUN_MS) {
    return parsed.slice(-maxBlocks);
  }
  const closed = { ...open, activities: open.activities!.map((a) => ({ ...a })) };
  finishRun(closed, mtimeMs);
  return [...parsed.slice(0, -1), ...(keptBlock(closed) ? [closed] : [])].slice(-maxBlocks);
}

/** Turns a transcript into prompt/run blocks, keeping commentary, thinking and tools in order. */
function createBlockBuilder(prefix: string) {
  const blocks: StructuredStreamBlock[] = [];
  let run: StructuredStreamBlock | null = null;

  const finish = (ts: number) => {
    if (!run) return;
    finishRun(run, ts);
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
    turnDuration(ms: number, ts: number) {
      finish(ts);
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
    /** Notes something that is not a turn: it must not leave a new run open. */
    aside(key: number | string, ts: number, label: string) {
      const idle = !run;
      this.note(key, ts, label);
      if (idle) finish(ts);
    },
    /** The blocks before `settleBlocks`: one more than asked for, as it may drop the open run. */
    result(maxBlocks: number, pendingTasks: string[] = []) {
      // Forget blocks too old to be shown again, so a kept parser does not hold the whole history.
      for (let i = blocks.length - 1, kept = 0; i > 0; i--) {
        if (keptBlock(blocks[i]) && ++kept > maxBlocks) {
          blocks.splice(0, i);
          break;
        }
      }
      const lastRun = [...blocks].reverse().find((b) => b.kind === 'run');
      // A prompt opens its run eagerly; drop ones that never produced anything and have ended.
      return blocks
        .map((b) => (b === lastRun && pendingTasks.length > 0 ? { ...b, pendingTasks } : b))
        .filter(keptBlock)
        .slice(-(maxBlocks + 1));
    },
  };
}

function readJsonl(filePath: string, save?: SaveImage, source?: string): Array<Record<string, unknown> | null> {
  return (source ?? fs.readFileSync(filePath, 'utf8'))
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => {
      try {
        return JSON.parse(compactImages(l, save)) as Record<string, unknown>;
      } catch {
        return null;
      }
    });
}

const TAIL_CHUNK_BYTES = 64 * 1024;

function permissionModeOf(line: Buffer): string | undefined {
  if (!line.includes('"permissionMode"')) return undefined;
  try {
    const mode = (JSON.parse(line.toString('utf8')) as { permissionMode?: unknown } | null)?.permissionMode;
    return typeof mode === 'string' ? mode : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The permission mode a Claude session is in now. Claude can be in Auto without any launch flag
 * (its settings or Shift+Tab), and records the mode in its transcript. Read backwards from the end,
 * only as far as the last record that names it.
 */
export function readClaudePermissionMode(filePath: string): string | undefined {
  const fd = fs.openSync(filePath, 'r');
  try {
    // The pieces, in file order, of a line whose start has not been read yet.
    let pieces: Buffer[] = [];
    let end = fs.fstatSync(fd).size;
    while (end > 0) {
      const start = Math.max(0, end - TAIL_CHUNK_BYTES);
      const buf = Buffer.alloc(end - start);
      const chunk = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, start));
      let stop = chunk.length;
      let newline = chunk.lastIndexOf(10);
      while (newline >= 0) {
        const mode = permissionModeOf(Buffer.concat([chunk.subarray(newline + 1, stop), ...pieces]));
        if (mode !== undefined) return mode;
        pieces = [];
        stop = newline;
        newline = stop > 0 ? chunk.lastIndexOf(10, stop - 1) : -1;
      }
      pieces.unshift(chunk.subarray(0, stop));
      end = start;
    }
    return permissionModeOf(Buffer.concat(pieces));
  } finally {
    fs.closeSync(fd);
  }
}

/** Takes a transcript's records in file order; `result` can be asked for after any of them. */
interface RecordParser {
  push(rec: Record<string, unknown> | null): void;
  result(maxBlocks: number): StructuredStreamBlock[];
}

function agyParser(save?: SaveImage): RecordParser {
  const out = createBlockBuilder('agy');
  // Antigravity writes one GENERIC result per tool call, in call order.
  let pending: Array<{ act: RunActivityItem; args: Record<string, unknown> }> = [];
  const background = new Map<string, string>();
  let index = 0;

  const push = (rec: Record<string, unknown> | null) => {
    const i = index++;
    if (!rec) return;
    const type = String(rec.type || '');
    const key = typeof rec.step_index === 'number' ? rec.step_index : i;
    const ts = parseIsoMs(rec.created_at, Date.now());
    const images = imageMarkdown(rec.images ?? rec.attachments, save);
    const bodyText = messageText(rec.content ?? rec.parts, save).trim();
    const content = [bodyText, images].filter(Boolean).join('\n');

    if (type === 'USER_INPUT') {
      const text = [stripUserRequestTags(bodyText), images].filter(Boolean).join('\n');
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
      const media = [toolImages(rec.content ?? rec.parts, save), images].filter(Boolean).join('\n');
      if (media) out.say(key, ts, media);
      else if (call?.act.toolVerb === 'Read' && call.act.target && /\.(png|jpe?g|gif|webp)$/i.test(call.act.target)) {
        out.say(key, ts, imageMarkdown({ type: 'image', path: call.act.target }));
      }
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
  };

  return { push, result: (maxBlocks) => out.result(maxBlocks, [...background.values()]) };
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

function claudeParser(save?: SaveImage): RecordParser {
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

  let index = 0;

  const push = (rec: Record<string, unknown> | null) => {
    const i = index++;
    if (!rec || rec.isSidechain || rec.isMeta) return;
    const type = String(rec.type || '');
    const ts = parseIsoMs(rec.timestamp, Date.now());
    if (typeof rec.cwd === 'string') cwd = rec.cwd;
    if (rec.subtype === 'turn_duration' && typeof rec.durationMs === 'number') {
      out.turnDuration(rec.durationMs, ts);
      return;
    }

    // Messages typed (or sent by sub-agents) while Claude was busy are stored as attachments.
    const queued = rec.attachment as { type?: string; prompt?: unknown; commandMode?: string } | undefined;
    if (queued?.type === 'queued_command' && queued.prompt != null) {
      userText(i, ts, messageText(queued.prompt, save));
      return;
    }

    const msg = (rec.message && typeof rec.message === 'object' ? rec.message : null) as Record<string, unknown> | null;
    if (!msg) return;
    const content = msg.content;
    const items = Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];

    if (type === 'user') {
      if (rec.isCompactSummary) {
        out.aside(i, ts, 'Conversation compacted');
      } else if (typeof content === 'string') {
        userText(i, ts, messageText(content, save));
      } else {
        const prompt = messageText(items.filter(item => item.type !== 'tool_result'), save);
        if (prompt) userText(i, ts, prompt);
        for (const [index, item] of items.entries()) {
          if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
            const media = toolImages(item.content, save) || imageMarkdown(rec.toolUseResult, save);
            if (media) out.say(`${i}-${index}`, ts, media);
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
            toolById.delete(item.tool_use_id);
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
      if (typeof content === 'string') out.say(i, ts, messageText(content, save));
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
        } else {
          const text = messageText(item, save).trim();
          if (text) out.say(key, ts, text);
        }
      });
      // Each content block is its own record, so only the stop reason tells that the turn is over.
      // A thinking-only record can carry the stop reason ahead of the reply itself.
      // An API error (usage limit, overload) also ends the turn, with another stop reason.
      if (rec.isApiErrorMessage || (msg.stop_reason === 'end_turn' && (typeof content === 'string' || items.some((c) => c.type === 'text' || c.type === 'image')))) out.finish(ts);
    }
  };

  return { push, result: (maxBlocks) => out.result(maxBlocks, [...background.values()]) };
}

type RichTranscript = { filePath: string | null; mtimeMs: number; blocks: StructuredStreamBlock[] };

function createParser(provider: ProviderId, save?: SaveImage): RecordParser {
  return provider === 'claude' ? claudeParser(save) : agyParser(save);
}

function parseTranscript(provider: ProviderId, filePath: string, maxBlocks: number, save?: SaveImage) {
  const parser = createParser(provider, save);
  for (const rec of readJsonl(filePath, save)) parser.push(rec);
  return parser.result(maxBlocks);
}

/**
 * Parses one agent's transcript. The file comes from TranscriptResolver, which ties it to the
 * agent's terminal; never pick "the newest transcript in the folder" here.
 */
export function readRichAgentTranscript(
  provider: ProviderId,
  filePath: string | null,
  maxBlocks = 40,
  save?: SaveImage
): RichTranscript {
  if (!filePath) return { filePath: null, mtimeMs: 0, blocks: [] };
  try {
    const st = fs.statSync(filePath);
    const blocks = settleBlocks(parseTranscript(provider, filePath, maxBlocks, save), st.mtimeMs, maxBlocks);
    return { filePath, mtimeMs: st.mtimeMs, blocks };
  } catch {
    return { filePath, mtimeMs: 0, blocks: [] };
  }
}

/** Where a transcript's embedded images go. `scope` names who may see them. */
export interface TranscriptImages {
  scope: string;
  save: SaveImage;
  has: (ref: string) => boolean;
}

/** How far a transcript has been parsed, so that only appended bytes are read. */
interface ParseState {
  parser: RecordParser;
  refs: Set<string>;
  /** Stores an image and records its ref. */
  save: SaveImage;
  /** The caller's store, set on every read. */
  store: SaveImage;
  file: string;
  /** Bytes parsed, and the last of them: a rewritten file does not have them in place. */
  offset: number;
  tail: Buffer;
}

interface Parsed {
  stamp: string;
  fileSize: number;
  state: ParseState;
  blocks: StructuredStreamBlock[];
  size: number;
}

const TAIL_CHECK_BYTES = 64;

function newParseState(provider: ProviderId, file: string, save: SaveImage): ParseState {
  const refs = new Set<string>();
  const record: SaveImage = (data) => {
    const ref = state.store(data);
    if (ref !== 'unavailable') refs.add(ref);
    return ref;
  };
  const state: ParseState = {
    refs,
    save: record,
    store: save,
    file,
    offset: 0,
    tail: Buffer.alloc(0),
    parser: createParser(provider, record),
  };
  return state;
}

/** The bytes added since the last parse, or null when the file has to be parsed from the start. */
function appendedBytes(filePath: string, entry: Parsed, file: string, size: number): Buffer | null {
  const { offset, tail } = entry.state;
  if (entry.state.file !== file || size <= entry.fileSize || size < offset) return null;
  const from = offset - tail.length;
  const buf = Buffer.alloc(size - from);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytes = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from));
    return bytes.subarray(0, tail.length).equals(tail) ? bytes.subarray(tail.length) : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Parses the whole records in `chunk`; a half-written last line is left for the next read. */
function feed(state: ParseState, chunk: Buffer): void {
  let used = chunk.lastIndexOf(10) + 1;
  let text = chunk.toString('utf8', 0, used);
  // A last record still without its newline is taken once it is whole JSON.
  const rest = chunk.toString('utf8', used);
  if (rest.trimEnd().endsWith('}')) {
    try {
      JSON.parse(rest);
      text += rest;
      used = chunk.length;
    } catch {
      // still being written
    }
  }
  for (const rec of readJsonl('', state.save, text)) state.parser.push(rec);
  state.offset += used;
  const last = chunk.subarray(Math.max(0, used - TAIL_CHECK_BYTES), used);
  state.tail = Buffer.from(Buffer.concat([state.tail, last]).subarray(-TAIL_CHECK_BYTES));
}

/** A copy that later records do not change. */
function snapshot(blocks: StructuredStreamBlock[]): StructuredStreamBlock[] {
  return blocks.map((b) => (b.activities ? { ...b, activities: b.activities.map((a) => ({ ...a })) } : { ...b }));
}

/**
 * Keeps each parsed transcript until its file changes, then parses only what was appended: polling would
 * otherwise parse the whole JSONL every time. The callers must not change the returned blocks.
 */
export class TranscriptCache {
  private readonly entries = new Map<string, Parsed>();
  private size = 0;

  /** `maxSize` counts characters of the parsed blocks as JSON. */
  constructor(private readonly maxEntries = 64, private readonly maxSize = 48 * 1024 * 1024) {}

  read(provider: ProviderId, filePath: string | null, maxBlocks: number, images: TranscriptImages): RichTranscript {
    if (!filePath) return { filePath: null, mtimeMs: 0, blocks: [] };
    const key = JSON.stringify([images.scope, provider === 'claude', maxBlocks, filePath]);
    try {
      // Taken before reading: a write during the parse changes the stamp seen by the next call.
      const st = fs.statSync(filePath);
      // A replaced file has another inode, and a truncated or rewritten one another size or time.
      const stamp = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
      let entry = this.entries.get(key);
      // The image store is bounded: parsing again puts back the images it has dropped.
      const imagesKept = Boolean(entry && [...entry.state.refs].every(images.has));
      if (!entry || !imagesKept || entry.stamp !== stamp) {
        const file = `${st.dev}:${st.ino}`;
        let chunk = entry && imagesKept ? appendedBytes(filePath, entry, file, st.size) : null;
        const state = entry && chunk ? entry.state : newParseState(provider, file, images.save);
        chunk ??= fs.readFileSync(filePath);
        state.store = images.save;
        feed(state, chunk);
        const blocks = snapshot(state.parser.result(maxBlocks));
        entry = { stamp, fileSize: st.size, state, blocks, size: JSON.stringify(blocks).length };
      }
      this.keep(key, entry);
      return { filePath, mtimeMs: st.mtimeMs, blocks: settleBlocks(entry.blocks, st.mtimeMs, maxBlocks) };
    } catch {
      // A parse that failed part way cannot be continued.
      this.drop(key);
      return { filePath, mtimeMs: 0, blocks: [] };
    }
  }

  private drop(key: string): void {
    this.size -= this.entries.get(key)?.size ?? 0;
    this.entries.delete(key);
  }

  /** Stores the entry as the most recently used and drops the oldest ones over the bounds. */
  private keep(key: string, entry: Parsed): void {
    this.drop(key);
    this.size += entry.size;
    this.entries.set(key, entry);
    for (const [oldest] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.size <= this.maxSize) break;
      this.drop(oldest);
    }
  }
}

/** Parse a bounded transcript copy for the wiki, with no attachment writes. */
export function wikiTranscriptBlocks(kind: 'claude' | 'agy', source: string): StructuredStreamBlock[] {
  const parser = kind === 'claude' ? claudeParser() : agyParser();
  for (const rec of readJsonl('', undefined, source)) parser.push(rec);
  return parser.result(Infinity);
}

export interface TranscriptWrite {
  path: string;
  tool: 'write' | 'edit';
}

/** File writes requested by the tool calls in a chunk of Claude Code or Antigravity JSONL. */
export function extractFileWrites(chunk: string): TranscriptWrite[] {
  const writes: TranscriptWrite[] = [];
  const add = (name: string, args: unknown) => {
    const lower = name.toLowerCase();
    const tool = /^(write|write_to_file|create_file)$/.test(lower)
      ? 'write'
      : /^(edit|multiedit|replace_file_content|multi_replace_file_content)$/.test(lower)
        ? 'edit'
        : null;
    if (!tool || !args || typeof args !== 'object') return;
    const a = args as Record<string, unknown>;
    const raw = a.file_path ?? a.TargetFile ?? a.AbsolutePath;
    if (typeof raw !== 'string') return;
    let file = decodeArg(raw).trim();
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    if (file) writes.push({ path: file, tool });
  };

  for (const line of chunk.split('\n')) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_calls"')) continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const content = (rec.message as { content?: unknown } | undefined)?.content;
    if (Array.isArray(content)) {
      for (const item of content as Array<Record<string, unknown>>) {
        if (item?.type === 'tool_use') add(String(item.name || ''), item.input);
      }
    }
    if (Array.isArray(rec.tool_calls)) {
      for (const call of rec.tool_calls as Array<Record<string, unknown>>) add(String(call?.name || ''), call?.args);
    }
  }
  return writes;
}
