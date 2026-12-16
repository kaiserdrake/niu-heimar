import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** One Codex CLI run, read from its rollout log under ~/.codex/sessions. */
export interface CodexRun {
  id: string;
  cwd: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  startedAt: number;
  endedAt: number;
}

/** Tokens in the log are cumulative; the last count is the run's total. Cached input is not billed as new input. */
export function parseCodexRollout(text: string, fallbackId: string): CodexRun | null {
  let id = fallbackId;
  let cwd = '';
  let model = '';
  type Usage = { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  let usage: Usage | null = null;
  let first = 0;
  let last = 0;
  for (const line of text.split('\n')) {
    if (!line.includes('"session_meta"') && !line.includes('"turn_context"') && !line.includes('"token_count"')) continue;
    let rec: { timestamp?: string; type?: string; payload?: Record<string, unknown> };
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const p = rec.payload ?? {};
    const ts = Date.parse(rec.timestamp ?? '');
    if (Number.isFinite(ts)) {
      first = first || ts;
      last = Math.max(last, ts);
    }
    if (rec.type === 'session_meta') {
      if (typeof p.id === 'string') id = p.id;
      if (typeof p.cwd === 'string') cwd = p.cwd;
    } else if (rec.type === 'turn_context') {
      if (typeof p.model === 'string') model = p.model;
      if (!cwd && typeof p.cwd === 'string') cwd = p.cwd;
    } else if (rec.type === 'event_msg' && p.type === 'token_count') {
      const total = (p.info as { total_token_usage?: Usage } | null | undefined)?.total_token_usage;
      if (total) usage = total;
    }
  }
  if (!usage) return null;
  const input = Math.max(0, (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0));
  return { id, cwd, model: model || 'codex', inputTokens: input, outputTokens: usage.output_tokens ?? 0, startedAt: first, endedAt: last || first };
}

const cache = new Map<string, { mtimeMs: number; run: CodexRun | null }>();

function rollouts(dir: string, sinceMs: number, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) rollouts(full, sinceMs, out);
    else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
      try {
        if (fs.statSync(full).mtimeMs >= sinceMs) out.push(full);
      } catch {
        // vanished while scanning
      }
    }
  }
  return out;
}

/** Codex runs whose log changed since `sinceMs` (0 = all). Unchanged files come from a cache. */
export function readCodexRuns(sinceMs: number, root = path.join(os.homedir(), '.codex', 'sessions')): CodexRun[] {
  const runs: CodexRun[] = [];
  for (const file of rollouts(root, sinceMs)) {
    try {
      const { mtimeMs } = fs.statSync(file);
      let hit = cache.get(file);
      if (!hit || hit.mtimeMs !== mtimeMs) {
        hit = { mtimeMs, run: parseCodexRollout(fs.readFileSync(file, 'utf8'), path.basename(file, '.jsonl')) };
        cache.set(file, hit);
      }
      if (hit.run) runs.push(hit.run);
    } catch {
      // unreadable log: skip
    }
  }
  return runs;
}
