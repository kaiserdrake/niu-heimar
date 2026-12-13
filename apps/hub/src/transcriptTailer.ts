import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderId, RunActivityItem } from './types.js';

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
}

function truncateWithEllipsis(raw: string, maxLen: number): string {
  const s = raw.trim();
  if (s.length <= maxLen) return s;
  const slice = s.slice(0, maxLen).trimEnd();
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > maxLen * 0.65 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,:;.\-_]+$/, '')}…`;
}

/** Hides the hub-injected delegation brief from the chat's prompt bubble. */
function stripDelegationBrief(raw: string): string {
  return raw.replace(/<niu-delegation-policy>[\s\S]*?<\/niu-delegation-policy>\s*/gi, '').trim();
}

function stripUserRequestTags(raw: string): string {
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  const body = (m ? m[1] : raw).trim();
  return stripDelegationBrief(body).replace(/\n*<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
}

function normalizeToolActivity(
  id: string,
  name: string,
  args: Record<string, unknown>,
  startedAt: number,
  done: boolean
): RunActivityItem {
  const lower = name.toLowerCase();
  const str = (k: string) => {
    const v = args[k];
    if (typeof v !== 'string') return '';
    return v.trim().replace(/^"(.*)"$/, '$1').trim();
  };
  const filePath = str('Path') || str('file_path') || str('path') || str('TargetFile');
  const cmd = str('CommandLine') || str('command') || str('cmd');
  const summary = str('toolSummary') || str('description') || str('pattern') || str('query');

  let toolVerb = name;
  let target = filePath || summary || '';
  if (lower.includes('read') || lower === 'view_file') {
    toolVerb = 'Read';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('edit') || lower.includes('replace')) {
    toolVerb = 'Edit';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('write')) {
    toolVerb = 'Write';
    target = filePath ? path.basename(filePath) : target;
  } else if (lower.includes('run_command') || lower === 'bash') {
    toolVerb = 'Ran';
    target = summary || truncateWithEllipsis(cmd, 90);
  } else if (lower.includes('grep') || lower.includes('glob') || lower.includes('search')) {
    toolVerb = 'Search';
    target = summary || str('Query') || str('pattern');
  }

  return {
    id,
    kind: 'tool',
    label: target ? `${toolVerb} ${target}` : toolVerb,
    toolVerb,
    command: cmd ? cmd.slice(0, 400) : undefined,
    target: filePath || target || undefined,
    detail: filePath || cmd || summary || undefined,
    status: done ? 'done' : 'running',
    startedAt,
  };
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

export function findActiveTranscriptFile(provider: ProviderId, cwd?: string): string | null {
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
        if (st.size > 0) candidates.push({ file: f, mtimeMs: st.mtimeMs });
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
      if (searchDirs.length === 0) {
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
            if (st.size > 0) candidates.push({ file: full, mtimeMs: st.mtimeMs });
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

function parseAgyJsonl(filePath: string, maxBlocks: number): StructuredStreamBlock[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const blocks: StructuredStreamBlock[] = [];
  let currentRun: StructuredStreamBlock | null = null;
  let lastToolActivity: RunActivityItem | null = null;

  const finalizeCurrentRun = (ts: number) => {
    if (!currentRun) return;
    currentRun.status = 'done';
    currentRun.finishedAt = ts;
    if (currentRun.startedAt) {
      currentRun.durationMs = Math.max(0, ts - currentRun.startedAt);
    }
    if (currentRun.activities) {
      currentRun.activities = currentRun.activities.map((a) =>
        a.status === 'running' ? { ...a, status: 'done' } : a
      );
    }
    currentRun = null;
    lastToolActivity = null;
  };

  for (let i = 0; i < lines.length; i++) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(lines[i]) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = String(rec.type || '');
    const stepIdx = typeof rec.step_index === 'number' ? rec.step_index : i;
    const ts = parseIsoMs(rec.created_at, Date.now());

    if (type === 'USER_INPUT') {
      finalizeCurrentRun(ts);
      const text = stripUserRequestTags(String(rec.content || ''));
      if (!text) continue;
      blocks.push({
        id: `agy-prompt-${stepIdx}`,
        kind: 'prompt',
        createdAt: ts,
        text,
      });
      currentRun = {
        id: `agy-run-${stepIdx}`,
        kind: 'run',
        runId: `agy-run-${stepIdx}`,
        startedAt: ts,
        status: 'running',
        activities: [],
      };
      blocks.push(currentRun);
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      if (!currentRun) {
        currentRun = {
          id: `agy-run-${stepIdx}`,
          kind: 'run',
          runId: `agy-run-${stepIdx}`,
          startedAt: ts,
          status: 'running',
          activities: [],
        };
        blocks.push(currentRun);
      }
      const thinking = typeof rec.thinking === 'string' ? rec.thinking.trim() : '';
      if (thinking) {
        currentRun.activities = currentRun.activities || [];
        currentRun.activities.push({
          id: `agy-think-${stepIdx}`,
          kind: 'thinking',
          label: truncateWithEllipsis(thinking.split('\n')[0], 120),
          detail: thinking.slice(0, 1500),
          status: 'done',
          startedAt: ts,
        });
      }
      const toolCalls = Array.isArray(rec.tool_calls) ? (rec.tool_calls as Array<Record<string, unknown>>) : [];
      if (toolCalls.length > 0) {
        currentRun.activities = currentRun.activities || [];
        for (let idx = 0; idx < toolCalls.length; idx++) {
          const tc = toolCalls[idx];
          const name = String(tc.name || 'tool');
          const args = (tc.args && typeof tc.args === 'object' ? tc.args : {}) as Record<string, unknown>;
          const act = normalizeToolActivity(`agy-tool-${stepIdx}-${idx}`, name, args, ts, false);
          currentRun.activities.push(act);
          lastToolActivity = act;
        }
      }
      const content = typeof rec.content === 'string' ? rec.content.trim() : '';
      if (content) {
        currentRun.text = currentRun.text ? `${currentRun.text}\n\n${content}` : content;
        if (toolCalls.length === 0) {
          finalizeCurrentRun(ts);
        }
      }
      continue;
    }

    if (type === 'GENERIC' && currentRun && lastToolActivity) {
      const content = String(rec.content || '').trim();
      lastToolActivity.status = 'done';
      if (content) {
        const cleaned = content
          .replace(/^Created At:.*\nCompleted At:.*\n?/i, '')
          .trim();
        if (cleaned) {
          lastToolActivity.outputPreview = cleaned.slice(0, 400);
          lastToolActivity.outputFull = cleaned.slice(0, 4000);
        }
      }
      lastToolActivity = null;
    }
  }

  // If the last run hasn't been finalized but the file hasn't been modified for > 8s, mark it done
  if (currentRun && currentRun.status === 'running') {
    try {
      const st = fs.statSync(filePath);
      if (Date.now() - st.mtimeMs > 8000) {
        finalizeCurrentRun(st.mtimeMs);
      }
    } catch {
      // ignore
    }
  }

  return blocks.slice(-maxBlocks);
}

function parseClaudeJsonl(filePath: string, maxBlocks: number): StructuredStreamBlock[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const blocks: StructuredStreamBlock[] = [];
  let currentRun: StructuredStreamBlock | null = null;
  const toolById = new Map<string, RunActivityItem>();

  const finalizeCurrentRun = (ts: number) => {
    if (!currentRun) return;
    currentRun.status = 'done';
    currentRun.finishedAt = ts;
    if (currentRun.startedAt) {
      currentRun.durationMs = Math.max(0, ts - currentRun.startedAt);
    }
    if (currentRun.activities) {
      currentRun.activities = currentRun.activities.map((a) =>
        a.status === 'running' ? { ...a, status: 'done' } : a
      );
    }
    currentRun = null;
  };

  for (let i = 0; i < lines.length; i++) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(lines[i]) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = String(rec.type || '');
    const ts = parseIsoMs(rec.timestamp, Date.now());
    const msg = (rec.message && typeof rec.message === 'object' ? rec.message : null) as Record<string, unknown> | null;
    if (!msg) continue;

    if (type === 'user') {
      const content = msg.content;
      if (typeof content === 'string' && content.trim()) {
        finalizeCurrentRun(ts);
        blocks.push({
          id: `cc-prompt-${i}`,
          kind: 'prompt',
          createdAt: ts,
          text: stripDelegationBrief(content.trim()) || content.trim(),
        });
        currentRun = {
          id: `cc-run-${i}`,
          kind: 'run',
          runId: `cc-run-${i}`,
          startedAt: ts,
          status: 'running',
          activities: [],
        };
        blocks.push(currentRun);
      } else if (Array.isArray(content)) {
        for (const item of content as Array<Record<string, unknown>>) {
          if (item.type === 'tool_result' && typeof item.tool_use_id === 'string') {
            const act = toolById.get(item.tool_use_id);
            if (act) {
              act.status = item.is_error ? 'error' : 'done';
              const resText =
                typeof item.content === 'string'
                  ? item.content
                  : Array.isArray(item.content)
                    ? (item.content as Array<{ text?: string }>).map((c) => c.text || '').join('\n')
                    : '';
              if (resText.trim()) {
                act.outputPreview = resText.trim().slice(0, 400);
                act.outputFull = resText.trim().slice(0, 4000);
              }
            }
          }
        }
      }
      continue;
    }

    if (type === 'assistant') {
      if (!currentRun) {
        currentRun = {
          id: `cc-run-${i}`,
          kind: 'run',
          runId: `cc-run-${i}`,
          startedAt: ts,
          status: 'running',
          activities: [],
        };
        blocks.push(currentRun);
      }
      const content = msg.content;
      let hasToolUse = false;
      if (Array.isArray(content)) {
        currentRun.activities = currentRun.activities || [];
        for (let idx = 0; idx < content.length; idx++) {
          const item = content[idx] as Record<string, unknown>;
          if (item.type === 'thinking' && typeof item.thinking === 'string' && item.thinking.trim()) {
            const th = item.thinking.trim();
            currentRun.activities.push({
              id: `cc-think-${i}-${idx}`,
              kind: 'thinking',
              label: truncateWithEllipsis(th.split('\n')[0], 120),
              detail: th.slice(0, 1500),
              status: 'done',
              startedAt: ts,
            });
          } else if (item.type === 'tool_use') {
            hasToolUse = true;
            const tid = typeof item.id === 'string' ? item.id : `cc-tool-${i}-${idx}`;
            const name = String(item.name || 'tool');
            const input = (item.input && typeof item.input === 'object' ? item.input : {}) as Record<string, unknown>;
            const act = normalizeToolActivity(tid, name, input, ts, false);
            currentRun.activities.push(act);
            toolById.set(tid, act);
          } else if (item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
            const txt = item.text.trim();
            currentRun.text = currentRun.text ? `${currentRun.text}\n\n${txt}` : txt;
          }
        }
      }
      if (!hasToolUse && currentRun.text) {
        finalizeCurrentRun(ts);
      }
    }
  }

  if (currentRun && currentRun.status === 'running') {
    try {
      const st = fs.statSync(filePath);
      if (Date.now() - st.mtimeMs > 8000) {
        finalizeCurrentRun(st.mtimeMs);
      }
    } catch {
      // ignore
    }
  }

  return blocks.slice(-maxBlocks);
}

export function readRichAgentTranscript(
  provider: ProviderId,
  cwd?: string,
  maxBlocks = 24
): { filePath: string | null; mtimeMs: number; blocks: StructuredStreamBlock[] } {
  const filePath = findActiveTranscriptFile(provider, cwd);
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
