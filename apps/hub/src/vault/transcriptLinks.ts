/**
 * Fallback for agents that ignore the brief: watches the host transcripts of active sessions for writes
 * into the vault and links the note to the session. Only new transcript bytes are read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markLostAgent, type HcTerminalInfo } from '../herdr.js';
import type { TranscriptResolver } from '../transcriptResolver.js';
import { extractFileWrites, type TranscriptWrite } from '../transcriptTailer.js';
import type { VaultService } from './service.js';

export interface LinkableSession {
  id: string;
  usesVault?: boolean;
  /** Host cwd for the brief-based fallback scan, including the home fallback for SSH projects. */
  cwd: string;
  startedAt: number;
  /**
   * Transcripts written by the agents in this session's terminals, as TranscriptResolver ties them
   * to their processes. Their subagent transcripts belong to the session too.
   */
  transcripts: string[];
}

/**
 * The transcripts written in each session's terminals: those carrying its session label, finished ones
 * included, and the agents the hub recorded for it. One listing with labels serves all sessions.
 */
export async function sessionTranscripts(
  sessions: Array<{ id: string; domain: string; recorded: string[] }>,
  list: () => Promise<HcTerminalInfo[]>,
  resolver: Pick<TranscriptResolver, 'resolve'>
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (sessions.length === 0) return out;
  // Without a complete listing, each recorded terminal is looked up by itself.
  const listed = await list().catch(() => null);
  const byAddress = new Map(listed?.map((t) => [t.address, markLostAgent(t)]));
  for (const { id, domain, recorded } of sessions) {
    const addresses = new Set(recorded);
    for (const t of byAddress.values()) if (t.labels?.session === id) addresses.add(t.address);
    const files: string[] = [];
    for (const address of addresses) {
      const term = byAddress.get(address);
      // Only the session's own terminal resolves. A terminal on another hc machine may be unlisted.
      if (listed && !address.includes('/') && term?.labels?.session !== id) continue;
      const found = await resolver.resolve(address, undefined, { sessionId: id, domain }, term);
      if (found) files.push(found.file);
    }
    out.set(id, files);
  }
  return out;
}

const HEAD_BYTES = 64 * 1024;
const PENDING_MS = 10 * 60_000;

function readRange(file: string, from: number, length: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    return buf.subarray(0, fs.readSync(fd, buf, 0, length, from)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export class TranscriptLinker {
  private readonly offsets = new Map<string, number>();
  private pending: Array<TranscriptWrite & { sessionId: string; until: number }> = [];
  /** Which sessions the brief of an unowned transcript names, until the file changes. */
  private heads = new Map<string, { stamp: string; named: Map<string, boolean> }>();

  constructor(
    private readonly vault: VaultService,
    private readonly homeDir: string = os.homedir()
  ) {}

  private transcripts(cwd: string): string[] {
    const files: string[] = [];
    const list = (dir: string): fs.Dirent[] => {
      try {
        return fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return [];
      }
    };
    const projectDir = path.join(this.homeDir, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    for (const entry of list(projectDir)) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path.join(projectDir, entry.name));
      if (!entry.isDirectory()) continue;
      const subagents = path.join(projectDir, entry.name, 'subagents');
      for (const sub of list(subagents)) {
        if (sub.name.endsWith('.jsonl')) files.push(path.join(subagents, sub.name));
      }
    }
    const brain = path.join(this.homeDir, '.gemini', 'antigravity-cli', 'brain');
    for (const entry of list(brain)) {
      const file = path.join(brain, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(file)) files.push(file);
    }
    return files;
  }

  /** Claude Code task subagents of a transcript: `<transcript>/subagents/*.jsonl`. */
  private subagents(file: string): string[] {
    if (!file.endsWith('.jsonl')) return [];
    const dir = path.join(file.slice(0, -'.jsonl'.length), 'subagents');
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  }

  /**
   * Which session each transcript belongs to. A transcript owned by one session's terminal is that
   * session's; one claimed by two sessions (null) is ambiguous and never linked. A transcript no
   * terminal owns (an agent started outside the hub's labels) is linked only when its brief names
   * exactly one session; sharing the folder with a session is never enough.
   */
  private owners(sessions: LinkableSession[]): Map<string, { session: LinkableSession | null; owned: boolean }> {
    const owners = new Map<string, { session: LinkableSession | null; owned: boolean }>();
    const claim = (file: string, s: LinkableSession) => {
      const prev = owners.get(file);
      owners.set(file, { session: !prev || prev.session?.id === s.id ? s : null, owned: true });
    };
    for (const s of sessions) {
      for (const file of new Set(s.transcripts)) {
        claim(file, s);
        for (const sub of this.subagents(file)) claim(sub, s);
      }
    }

    // Rebuilt each pass, so that files no longer looked at are forgotten.
    const heads: TranscriptLinker['heads'] = new Map();
    const byCwd = new Map<string, LinkableSession[]>();
    for (const s of sessions) if (s.cwd) byCwd.set(s.cwd, [...(byCwd.get(s.cwd) ?? []), s]);
    for (const [cwd, group] of byCwd) {
      const since = Math.min(...group.map((s) => s.startedAt));
      for (const file of this.transcripts(cwd)) {
        if (owners.has(file)) continue;
        try {
          const st = fs.statSync(file);
          if ((st.birthtimeMs || st.mtimeMs) < since) continue;
        } catch {
          continue;
        }
        // A subagent belongs to the transcript it was spawned from.
        const parts = file.split(path.sep);
        const sub = parts.lastIndexOf('subagents');
        const source = sub > 0 ? `${parts.slice(0, sub).join(path.sep)}.jsonl` : file;
        if (owners.has(source)) continue;
        const named = this.namedIn(source, group, heads);
        if (named.length === 1) owners.set(file, { session: named[0], owned: false });
      }
    }
    this.heads = heads;
    return owners;
  }

  /** The sessions that the start of a transcript names. It is read again only after the file changed. */
  private namedIn(file: string, group: LinkableSession[], heads: TranscriptLinker['heads']): LinkableSession[] {
    try {
      const st = fs.statSync(file);
      const stamp = [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
      let entry = heads.get(file) ?? this.heads.get(file);
      if (entry?.stamp !== stamp) entry = { stamp, named: new Map() };
      const unknown = group.filter((s) => !entry.named.has(s.id));
      if (unknown.length > 0) {
        const head = readRange(file, 0, HEAD_BYTES);
        for (const s of unknown) {
          entry.named.set(s.id, head.includes(`/api/sessions/${s.id}/`) || head.includes(`session_id: \\"${s.id}\\"`));
        }
      }
      heads.set(file, entry);
      return group.filter((s) => entry.named.get(s.id));
    } catch {
      return [];
    }
  }

  public scan(sessions: LinkableSession[], now = Date.now()): void {
    for (const [file, { session, owned }] of this.owners(sessions)) {
      if (!session) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      if (session.usesVault === false) {
        this.offsets.set(file, stat.size);
        continue;
      }
      const born = stat.birthtimeMs || stat.mtimeMs;
      let from = this.offsets.get(file);
      if (from === undefined) {
        if (born < session.startedAt) {
          // A resumed conversation: only what is written from now on belongs to this session.
          if (!owned) continue;
          this.offsets.set(file, stat.size);
          continue;
        }
        from = 0;
      }
      if (stat.size <= from) continue;
      const chunk = readRange(file, from, stat.size - from);
      const complete = chunk.lastIndexOf('\n');
      if (complete === -1) continue;
      const used = chunk.slice(0, complete + 1);
      this.offsets.set(file, from + Buffer.byteLength(used));
      for (const write of extractFileWrites(used)) {
        this.pending.push({ ...write, sessionId: session.id, until: now + PENDING_MS });
      }
    }

    // The tool call is logged before the file exists, so unresolved writes are retried for a while.
    this.pending = this.pending.filter((w) => {
      if (!this.vault.store.relFromAbsolute(w.path)) return false;
      try {
        return !this.vault.recordAgentWrite(w.path, w.sessionId, w.tool) && now < w.until;
      } catch {
        return false;
      }
    });
  }
}
