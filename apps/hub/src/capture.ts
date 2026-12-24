// Hub-side terminal capture. Output goes to a private log file that lives from Start to End,
// so a capture does not depend on any browser pane or socket.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { renderCapture, PAINT_START, type CaptureSize, type RenderResult } from './captureRender.js';
import { buildHcEnv, type HerdrCoreBridge } from './herdr.js';

export type CaptureKind = 'hc' | 'shell';
export type CaptureEnd = 'exited' | 'truncated' | 'lost';
export interface CaptureInfo {
  kind: CaptureKind;
  id: string;
  state: 'recording' | 'ended';
  reason?: CaptureEnd;
  startedAt: number;
}
export type CaptureResult = RenderResult & { reason?: CaptureEnd };

/** What a source writes into. */
export interface CaptureSink {
  size(size: CaptureSize): void;
  data(chunk: string): void;
  /** The capture begins here. Earlier data only restores the screen. */
  mark(offset?: number): void;
  end(reason: CaptureEnd, trimFrom?: string): void;
}
export type CaptureSource = (sink: CaptureSink) => Promise<{ stop: () => void }>;

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CAPTURES = 8;
/** An ended capture nobody collects is deleted, since it may hold secrets. */
const ENDED_TTL_MS = 24 * 60 * 60 * 1000;
const LOG_NAME = /^(\d+)-[0-9a-f-]+\.log$/;

interface Entry extends CaptureInfo {
  pty: boolean;
  file: string;
  fd: number | null;
  bytes: number;
  length: number;
  start: number;
  sizes: Array<CaptureSize & { at: number }>;
  trimFrom?: string;
  stop?: () => void;
  expiry?: ReturnType<typeof setTimeout>;
  finishing: boolean;
}

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const info = ({ kind, id, state, reason, startedAt }: Entry): CaptureInfo => ({ kind, id, state, reason, startedAt });

export class Captures {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly dir: string, private readonly maxBytes = MAX_BYTES) {}

  /** Removes logs left by a hub that is no longer running. */
  cleanOrphans(): void {
    let names: string[];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      const pid = Number(LOG_NAME.exec(name)?.[1]);
      if (!pid) continue;
      if (pid !== process.pid) {
        try { process.kill(pid, 0); continue; } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ESRCH') continue;
        }
      } else if ([...this.entries.values()].some(e => path.basename(e.file) === name)) continue;
      fs.rmSync(path.join(this.dir, name), { force: true });
    }
  }

  list(): CaptureInfo[] {
    return [...this.entries.values()].map(info);
  }

  peek(kind: CaptureKind, id: string): (CaptureInfo & { pty: boolean }) | undefined {
    const entry = this.entries.get(`${kind}:${id}`);
    return entry && { ...info(entry), pty: entry.pty };
  }

  async start(kind: CaptureKind, id: string, pty: boolean, source: CaptureSource): Promise<CaptureInfo> {
    const key = `${kind}:${id}`;
    const existing = this.entries.get(key);
    if (existing) return info(existing);
    if (this.entries.size >= MAX_CAPTURES) fail(429, `Only ${MAX_CAPTURES} captures can run at once. End one first.`);

    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.dir, 0o700);
    const file = path.join(this.dir, `${process.pid}-${randomUUID()}.log`);
    const entry: Entry = {
      kind, id, pty, state: 'recording', startedAt: Date.now(), file, fd: fs.openSync(file, 'wx', 0o600),
      bytes: 0, length: 0, start: 0, sizes: [], finishing: false,
    };
    this.entries.set(key, entry);
    try {
      const { stop } = await source(this.sink(entry));
      // It may have ended or been discarded while starting.
      if (entry.state === 'ended' || this.entries.get(key) !== entry) stop();
      else entry.stop = stop;
    } catch (err) {
      this.remove(entry);
      throw err;
    }
    return info(entry);
  }

  async finish(kind: CaptureKind, id: string): Promise<CaptureResult> {
    const entry = this.entries.get(`${kind}:${id}`) ?? fail(404, 'No capture is running for this terminal');
    if (entry.finishing) fail(409, 'This capture is already ending');
    entry.finishing = true;
    this.halt(entry);
    try {
      let data = fs.readFileSync(entry.file, 'utf8');
      if (entry.trimFrom) {
        const at = data.lastIndexOf(entry.trimFrom);
        if (at >= entry.start) data = data.slice(0, at);
      }
      const result = await renderCapture({
        data, start: entry.start, sizes: entry.sizes, includeCursorLine: entry.reason === 'exited',
      });
      this.remove(entry);
      return { ...result, truncated: result.truncated || entry.reason === 'truncated', reason: entry.reason };
    } catch (err) {
      // Keep the log so End can be retried.
      entry.finishing = false;
      throw err;
    }
  }

  discard(kind: CaptureKind, id: string): void {
    const entry = this.entries.get(`${kind}:${id}`);
    if (entry) this.remove(entry);
  }

  dispose(): void {
    for (const entry of [...this.entries.values()]) this.remove(entry);
  }

  private sink(entry: Entry): CaptureSink {
    return {
      size: ({ cols, rows }) => {
        const last = entry.sizes.at(-1);
        if (entry.state === 'recording' && (last?.cols !== cols || last.rows !== rows)) {
          entry.sizes.push({ at: entry.length, cols, rows });
        }
      },
      data: chunk => {
        if (entry.state !== 'recording' || entry.fd === null || !chunk) return;
        const bytes = Buffer.byteLength(chunk);
        if (entry.bytes + bytes > this.maxBytes) return this.end(entry, 'truncated');
        try {
          fs.writeFileSync(entry.fd, chunk);
        } catch {
          return this.end(entry, 'lost');
        }
        entry.bytes += bytes;
        entry.length += chunk.length;
      },
      mark: offset => { entry.start = offset ?? entry.length; },
      end: (reason, trimFrom) => {
        if (entry.state !== 'recording') return;
        entry.trimFrom = trimFrom;
        this.end(entry, reason);
      },
    };
  }

  private end(entry: Entry, reason: CaptureEnd): void {
    entry.reason = reason;
    this.halt(entry);
    entry.expiry = setTimeout(() => this.remove(entry), ENDED_TTL_MS);
    entry.expiry.unref();
  }

  private halt(entry: Entry): void {
    entry.state = 'ended';
    const stop = entry.stop;
    entry.stop = undefined;
    stop?.();
    if (entry.fd !== null) fs.closeSync(entry.fd);
    entry.fd = null;
  }

  private remove(entry: Entry): void {
    this.halt(entry);
    clearTimeout(entry.expiry);
    fs.rmSync(entry.file, { force: true });
    const key = `${entry.kind}:${entry.id}`;
    if (this.entries.get(key) === entry) this.entries.delete(key);
  }
}

/** Where the observer's opening repaint ends, or null while it is incomplete. */
export function paintEnd(text: string): number | null {
  const from = text.indexOf(PAINT_START);
  if (from < 0) return null;
  // The repaint ends by placing the cursor. A full-screen program adds a second screen.
  const cursor = /\x1b\[\d+;\d+H\x1b\[0m|\x1b\[H\x1b\[0m$/g;
  cursor.lastIndex = from;
  if (!cursor.exec(text)) return null;
  let end = cursor.lastIndex;
  if (text.startsWith('\x1b[?1049h', end)) {
    if (!cursor.exec(text)) return null;
    end = cursor.lastIndex;
  }
  return end;
}

/** hc restores its own terminal with this when the observer detaches or the program exits. */
const OBSERVER_TEARDOWN = '\x1b[?2026l\x1b[?1049h';
const POLL_MS = 500;
const PAINT_QUIET_MS = 100;
const PAINT_TIMEOUT_MS = 3000;

type Observer = Pick<import('node-pty').IPty, 'kill' | 'onData' | 'onExit'>;
function spawnObserver(address: string, size: CaptureSize): Observer {
  const nodePty: typeof import('node-pty') = createRequire(import.meta.url)('node-pty');
  // --observe never types or resizes. The size given here does not reach the terminal.
  return nodePty.spawn(process.env.HERDR_BIN || 'hc', ['attach', '--observe', address], {
    ...size, name: 'xterm-256color', cwd: homedir(),
    env: { ...buildHcEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
}

export function hcCaptureSource(address: string, bridge: Pick<HerdrCoreBridge, 'getTerminal'>): CaptureSource {
  const look = () => bridge.getTerminal(address, { timeout: 5000, inspectPrompt: false });
  const sizeOf = (terminal: unknown): CaptureSize | undefined => {
    const { cols, rows } = (terminal ?? {}) as { cols?: unknown; rows?: unknown };
    return Number.isInteger(cols) && Number.isInteger(rows) && Number(cols) > 0 && Number(rows) > 0
      ? { cols: Number(cols), rows: Number(rows) } : undefined;
  };
  return async sink => {
    const terminal = await look();
    if (!terminal || terminal.state === 'finished') fail(409, 'This terminal has already exited');
    const size = sizeOf(terminal) ?? { cols: 200, rows: 120 };
    sink.size(size);

    const observer = spawnObserver(address, size);
    let stopped = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(poll);
      try { observer.kill(); } catch { /* already gone */ }
    };

    await new Promise<void>((resolve, reject) => {
      let head: string | null = '';
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const painted = () => {
        if (head === null) return;
        const end = paintEnd(head);
        sink.mark(end ?? head.length);
        const received = head.length > 0;
        head = null;
        clearTimeout(quiet);
        clearTimeout(limit);
        if (received) resolve();
        else {
          stop();
          reject(Object.assign(new Error('Could not watch this terminal'), { statusCode: 502 }));
        }
      };
      const limit = setTimeout(painted, PAINT_TIMEOUT_MS);
      observer.onData(chunk => {
        if (stopped) return;
        sink.data(chunk);
        if (head === null) return;
        head += chunk;
        clearTimeout(quiet);
        // Busy terminals are never quiet, so do not wait for that once the repaint is complete.
        if (paintEnd(head) !== null) quiet = setTimeout(painted, PAINT_QUIET_MS);
      });
      observer.onExit(async () => {
        painted();
        if (stopped) return;
        stopped = true;
        clearInterval(poll);
        const after = await look();
        sink.end(!after || after.state === 'finished' ? 'exited' : 'lost', OBSERVER_TEARDOWN);
      });
    });

    // The observer stream does not say when the terminal is resized.
    let looking = false;
    if (!stopped) poll = setInterval(async () => {
      if (looking) return;
      looking = true;
      try {
        const next = sizeOf(await look());
        if (next && !stopped) sink.size(next);
      } finally {
        looking = false;
      }
    }, POLL_MS);
    return { stop };
  };
}
