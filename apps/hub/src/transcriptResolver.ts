/**
 * Finds the transcript that the agent in a given hc terminal is writing, by its process instead of
 * by guessing from the folder: several agents (other sessions' leads, workers) can work in one cwd.
 *
 * SSH projects also run agents on the hub. Only the agent’s host cwd matters for Claude.
 * Claude Code: `~/.claude/sessions/<pid>.json` names the conversation (`sessionId`, which changes on
 * /clear and resume) and the folder it was started in; the transcript is
 * `~/.claude/projects/<encoded cwd>/<sessionId>.jsonl`.
 * Antigravity: the process keeps `~/.gemini/antigravity-cli/presence/<conversationId>.lock` open;
 * the transcript is `brain/<conversationId>/.system_generated/logs/transcript.jsonl`.
 *
 * When no process can be tied to a transcript the answer is null, never "the newest file": showing
 * nothing beats showing another agent's work. A terminal whose agent has exited keeps the last
 * transcript seen for it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HcTerminalInfo } from './herdr.js';
import type { ProviderId } from './types.js';

export type TranscriptKind = 'claude' | 'agy';

export interface ResolvedTranscript {
  file: string;
  kind: TranscriptKind;
  /** False when the agent has exited and this is the last transcript seen for the terminal. */
  live: boolean;
  /** The resolver observed an earlier conversation in this same terminal. */
  replaced?: boolean;
}

export interface TranscriptResolverOptions {
  getTerminal: (address: string) => Promise<HcTerminalInfo | null>;
  homeDir?: string;
  procDir?: string;
  /** Remembers each terminal's last transcript across hub restarts. */
  stateFile?: string;
  /** How long one `hc get` answer is reused. */
  ttlMs?: number;
  now?: () => number;
}

interface Found {
  file: string;
  kind: TranscriptKind;
  sessionId?: string;
  terminalCreatedAt?: number;
  replaced?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESENCE_RE = /[\\/]antigravity-cli[\\/]presence[\\/]([0-9a-f-]{36})\.lock$/i;
const MAX_REMEMBERED = 500;
const MAX_DESCENDANTS = 32;
const LOG_TAIL_BYTES = 512 * 1024;

export function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

function readTail(file: string, bytes: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    return buf.subarray(0, fs.readSync(fd, buf, 0, len, size - len)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export class TranscriptResolver {
  private readonly homeDir: string;
  private readonly procDir: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly last = new Map<string, Found>();
  private readonly terms = new Map<string, { at: number; term: Promise<HcTerminalInfo | null> }>();
  private readonly scans = new Map<string, { at: number; found: Found | null | undefined }>();

  constructor(private readonly opts: TranscriptResolverOptions) {
    this.homeDir = opts.homeDir ?? os.homedir();
    this.procDir = opts.procDir ?? '/proc';
    this.ttlMs = opts.ttlMs ?? 2000;
    this.now = opts.now ?? Date.now;
    this.load();
  }

  /**
   * The transcript of the agent in terminal `address`, or null when it cannot be told for sure.
   * `listed` is the terminal from a snapshot the caller already holds, in place of an `hc get`.
   */
  async resolve(address: string, provider?: ProviderId, owner?: { sessionId: string; domain: string }, listed?: HcTerminalInfo): Promise<ResolvedTranscript | null> {
    const term = listed ?? await this.terminal(address);
    if (owner && term?.labels?.domain && term.labels.domain !== owner.domain) return null;
    return this.resolveTerminal(address, term, provider, owner?.sessionId);
  }

  /** Same as `resolve`, for a terminal already fetched with `hc get`. */
  resolveTerminal(address: string, term: HcTerminalInfo | null, provider?: ProviderId, sessionId?: string): ResolvedTranscript | null {
    if (sessionId !== undefined && term?.labels?.session !== sessionId) return null;
    const kinds: TranscriptKind[] =
      provider === 'claude' ? ['claude'] : provider === 'gemini-neon' ? ['agy'] : provider ? [] : ['claude', 'agy'];
    if (kinds.length === 0) return null;
    const prev = this.last.get(address);
    const sameTerminal = term?.created_ms !== undefined &&
      term.created_ms === prev?.terminalCreatedAt && prev?.sessionId === term.labels?.session;
    const live = term && term.state !== 'finished' ? this.scanProcesses(address, term, kinds) : undefined;
    if (live !== undefined) {
      // The agent is running: its own conversation or nothing (a fresh /clear has no file yet).
      if (live === null) return null;
      const replaced = sameTerminal && Boolean(prev?.replaced || prev?.file !== live.file);
      this.remember(address, { ...live, sessionId: term?.labels?.session, terminalCreatedAt: term?.created_ms, replaced });
      return fs.existsSync(live.file) ? {
        file: live.file, kind: live.kind, live: true, ...(sessionId && replaced ? { replaced } : {}),
      } : null;
    }
    if (!prev || !kinds.includes(prev.kind) || !fs.existsSync(prev.file)) return null;
    if (sessionId !== undefined && !sameTerminal) return null;
    return { file: prev.file, kind: prev.kind, live: false, ...(sessionId && prev.replaced ? { replaced: true } : {}) };
  }

  private terminal(address: string): Promise<HcTerminalInfo | null> {
    const hit = this.terms.get(address);
    const now = this.now();
    if (hit && now - hit.at < this.ttlMs) return hit.term;
    const term = this.opts.getTerminal(address).catch(() => null);
    this.terms.set(address, { at: now, term });
    if (this.terms.size > MAX_REMEMBERED) this.terms.delete(this.terms.keys().next().value as string);
    return term;
  }

  /** `fromProcesses` walks /proc synchronously, so its answer is reused for `ttlMs`. */
  private scanProcesses(address: string, term: HcTerminalInfo, kinds: TranscriptKind[]): Found | null | undefined {
    const key = JSON.stringify([address, term.pid, term.foreground?.pid, term.created_ms, kinds]);
    const now = this.now();
    const hit = this.scans.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.found;
    const found = this.fromProcesses(term, kinds);
    this.scans.delete(key);
    this.scans.set(key, { at: now, found });
    if (this.scans.size > MAX_REMEMBERED) this.scans.delete(this.scans.keys().next().value as string);
    return found;
  }

  /**
   * undefined: no agent process found in the terminal. null: an agent runs but its transcript
   * cannot be named exactly.
   */
  private fromProcesses(term: HcTerminalInfo, kinds: TranscriptKind[]): Found | null | undefined {
    let result: Found | null | undefined;
    for (const pid of this.candidatePids(term)) {
      for (const kind of kinds) {
        const found = kind === 'claude' ? this.claudeFor(pid) : this.agyFor(pid);
        if (found) return found;
        if (found === null) result = null;
      }
    }
    return result;
  }

  /** The terminal's foreground process first, then its root process and that one's descendants. */
  private candidatePids(term: HcTerminalInfo): number[] {
    const out: number[] = [];
    const add = (pid: unknown) => {
      if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && !out.includes(pid)) out.push(pid);
    };
    add(term.foreground?.pid);
    add(term.pid);
    if (typeof term.pid === 'number') {
      const queue = [term.pid];
      while (queue.length > 0 && out.length < MAX_DESCENDANTS) {
        const pid = queue.shift() as number;
        for (const child of this.children(pid)) {
          add(child);
          queue.push(child);
        }
      }
    }
    return out;
  }

  private children(pid: number): number[] {
    const out: number[] = [];
    const taskDir = path.join(this.procDir, String(pid), 'task');
    let tasks: string[] = [];
    try {
      tasks = fs.readdirSync(taskDir);
    } catch {
      return out;
    }
    for (const tid of tasks) {
      try {
        for (const s of fs.readFileSync(path.join(taskDir, tid, 'children'), 'utf8').trim().split(/\s+/)) {
          const n = Number(s);
          if (n > 0) out.push(n);
        }
      } catch {
        // thread gone
      }
    }
    return out;
  }

  /** Field 22 of /proc/<pid>/stat; null when the process is gone, undefined without a /proc. */
  private procStart(pid: number): string | null | undefined {
    try {
      const stat = fs.readFileSync(path.join(this.procDir, String(pid), 'stat'), 'utf8');
      // `comm` may hold spaces and parens; the fields after the last ')' start at field 3.
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
    } catch {
      return fs.existsSync(this.procDir) ? null : undefined;
    }
  }

  private claudeFor(pid: number): Found | undefined {
    let meta: { pid?: number; sessionId?: string; cwd?: string; procStart?: string };
    try {
      meta = JSON.parse(fs.readFileSync(path.join(this.homeDir, '.claude', 'sessions', `${pid}.json`), 'utf8'));
    } catch {
      return undefined;
    }
    if (meta.pid !== undefined && meta.pid !== pid) return undefined;
    if (typeof meta.sessionId !== 'string' || !UUID_RE.test(meta.sessionId)) return undefined;
    // A file left behind by an exited process whose pid was reused.
    const started = this.procStart(pid);
    if (started === null || (started !== undefined && meta.procStart && meta.procStart !== started)) return undefined;

    const projects = path.join(this.homeDir, '.claude', 'projects');
    const name = `${meta.sessionId}.jsonl`;
    const primary = meta.cwd ? path.join(projects, encodeClaudeProjectDir(meta.cwd), name) : null;
    if (primary && fs.existsSync(primary)) return { file: primary, kind: 'claude' };
    // Session ids are unique, so finding the file in another project folder is still exact.
    try {
      for (const dir of fs.readdirSync(projects)) {
        const f = path.join(projects, dir, name);
        if (fs.existsSync(f)) return { file: f, kind: 'claude' };
      }
    } catch {
      // no projects folder yet
    }
    return primary ? { file: primary, kind: 'claude' } : undefined;
  }

  /** null when the process holds several conversations and its log does not say which is current. */
  private agyFor(pid: number): Found | null | undefined {
    const fdDir = path.join(this.procDir, String(pid), 'fd');
    let fds: string[];
    try {
      fds = fs.readdirSync(fdDir);
    } catch {
      return undefined;
    }
    const locks = new Map<string, string>();
    const logs: string[] = [];
    for (const fd of fds) {
      let target: string;
      try {
        target = fs.readlinkSync(path.join(fdDir, fd));
      } catch {
        continue;
      }
      const m = PRESENCE_RE.exec(target);
      if (m) locks.set(m[1], path.dirname(path.dirname(target)));
      else if (/[\\/]antigravity-cli[\\/]log[\\/][^\\/]+\.log$/.test(target)) logs.push(target);
    }
    if (locks.size === 0) return undefined;
    let id: string | undefined;
    if (locks.size === 1) {
      id = [...locks.keys()][0];
    } else {
      // Several open conversations: the one the process's own log mentions last.
      let best = -1;
      for (const log of new Set(logs)) {
        let tail = '';
        try {
          tail = readTail(log, LOG_TAIL_BYTES);
        } catch {
          continue;
        }
        for (const candidate of locks.keys()) {
          const at = tail.lastIndexOf(candidate);
          if (at > best) {
            best = at;
            id = candidate;
          }
        }
      }
      if (!id) return null;
    }
    const root = locks.get(id) as string;
    return { file: path.join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), kind: 'agy' };
  }

  private remember(address: string, found: Found): void {
    const prev = this.last.get(address);
    if (prev && prev.file === found.file && prev.kind === found.kind &&
        prev.sessionId === found.sessionId && prev.terminalCreatedAt === found.terminalCreatedAt &&
        prev.replaced === found.replaced) return;
    this.last.delete(address);
    this.last.set(address, found);
    while (this.last.size > MAX_REMEMBERED) this.last.delete(this.last.keys().next().value as string);
    this.save();
  }

  private load(): void {
    if (!this.opts.stateFile) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.opts.stateFile, 'utf8')) as Record<string, Found>;
      for (const [address, f] of Object.entries(raw)) {
        if (f && typeof f.file === 'string' && (f.kind === 'claude' || f.kind === 'agy')) this.last.set(address, f);
      }
    } catch {
      // first run
    }
  }

  private save(): void {
    if (!this.opts.stateFile) return;
    try {
      fs.mkdirSync(path.dirname(this.opts.stateFile), { recursive: true });
      const tmp = `${this.opts.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.last)));
      fs.renameSync(tmp, this.opts.stateFile);
    } catch {
      // memory still holds it
    }
  }
}
