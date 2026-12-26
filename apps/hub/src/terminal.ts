import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import type { WebSocket } from 'ws';
import type { CaptureSink } from './capture.js';
import { expandHome } from './db.js';
import { domainEnv } from './guard.js';
import { buildHcEnv } from './herdr.js';
import type { ProjectConfig } from './types.js';
import { buildSshArgs, shellQuotePath } from './workspace.js';

interface ActivePty {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  listeners: Set<WebSocket>;
  getScrollback: () => string;
  size: () => { cols: number; rows: number };
  /** Captures that receive the output whether or not a browser is attached. */
  taps: Set<CaptureSink>;
}

export class TerminalManager {
  private readonly ptys = new Map<string, ActivePty>();
  private readonly spawning = new Map<string, Promise<ActivePty>>();
  private readonly hcBin = process.env.HERDR_BIN || 'hc';

  async attachHerdrTerminal(herdrId: string, ws: WebSocket, inputGuard: () => Promise<() => boolean>): Promise<void> {
    if (!/^[a-zA-Z0-9._:/-]+$/.test(herdrId)) {
      ws.send(JSON.stringify({ type: 'data', data: `\r\n[invalid hc terminal id: ${herdrId}]\r\n` }));
      ws.close(1008, 'Invalid terminal id');
      return;
    }

    // The browser sends its first resize as soon as the socket opens, before hc get resolves.
    type Frame = { type: 'resize'; cols: number; rows: number } | { type: 'input'; data: string };
    const pending: Frame[] = [];
    let queuedBytes = 0;
    let processFrame = (frame: Frame) => {
      if (frame.type === 'input') queuedBytes += Buffer.byteLength(frame.data);
      if (pending.length >= 512 || queuedBytes > 1024 * 1024) {
        ws.close(1009, 'Too much input before terminal attach');
        return;
      }
      pending.push(frame);
    };
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'input' && typeof msg.data === 'string') {
          processFrame({ type: 'input', data: msg.data });
        } else if (msg.type === 'resize' && Number.isFinite(msg.cols) && Number.isFinite(msg.rows)) {
          processFrame({ type: 'resize', cols: Math.max(20, Math.min(400, Math.floor(msg.cols))),
            rows: Math.max(5, Math.min(200, Math.floor(msg.rows))) });
        }
      } catch {
        // Ignore malformed frames.
      }
    });

    const env = {
      ...buildHcEnv(),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    } as Record<string, string>;

    try {
      const [nodePty, canWrite] = await Promise.all([import('node-pty'), inputGuard()]);
      if (ws.readyState !== 1) return;
      const ptyProc = nodePty.spawn(this.hcBin, ['attach', '--history', '5000', herdrId], {
        name: 'xterm-256color',
        cols: 120,
        rows: 34,
        cwd: os.homedir(),
        env,
      });

      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        try {
          ptyProc.kill();
        } catch {
          // already exited
        }
      };

      ptyProc.onData((chunk) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'data', data: chunk }));
        }
      });

      ptyProc.onExit(({ exitCode }) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'exit', exitCode }));
        }
      });

      processFrame = (frame) => {
        if (frame.type === 'resize') ptyProc.resize(frame.cols, frame.rows);
        else if (canWrite()) ptyProc.write(frame.data);
      };
      ws.on('close', cleanup);
      ws.on('error', cleanup);
      for (const frame of pending) processFrame(frame);
      pending.length = 0;
    } catch (err) {
      if (ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: 'data',
            data: `\r\n[error] Failed to attach to hc terminal ${herdrId}: ${(err as Error).message}\r\n`,
          })
        );
      }
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'exit', exitCode: 1 }));
      ws.close(1011, 'PTY attach failed');
    }
  }

  async attachSession(sessionId: string, project: ProjectConfig, cwdOverride: string | null, ws: WebSocket, launchCwd?: string): Promise<void> {
    const key = `sess:${sessionId}`;
    const entry = this.ptys.get(key) ?? await this.startShell(key, project, cwdOverride, launchCwd);
    this.wireSocket(entry, ws);
  }

  async writeToSession(
    sessionId: string,
    project: ProjectConfig,
    cwdOverride: string | null,
    data: string,
    launchCwd?: string
  ): Promise<void> {
    const key = `sess:${sessionId}`;
    let entry = this.ptys.get(key);
    if (!entry) {
      entry = await this.startShell(key, project, cwdOverride, launchCwd);
      // Give the newly spawned login shell a brief moment to initialize before writing.
      await new Promise((r) => setTimeout(r, 250));
    }
    entry.write(data);
  }

  /** Returns the function that stops the capture, or undefined when the session has no shell. */
  captureSession(sessionId: string, sink: CaptureSink): (() => void) | undefined {
    const entry = this.ptys.get(`sess:${sessionId}`);
    if (!entry) return;
    sink.size(entry.size());
    sink.data(entry.getScrollback());
    sink.mark();
    entry.taps.add(sink);
    return () => void entry.taps.delete(sink);
  }

  closeSession(sessionId: string): void {
    const key = `sess:${sessionId}`;
    // A shell still starting is closed by startShell once it is up.
    this.spawning.delete(key);
    const entry = this.ptys.get(key);
    if (!entry) return;
    this.ptys.delete(key);
    try {
      entry.kill();
    } catch {
      // already exited
    }
    for (const client of entry.listeners) {
      try {
        if (client.readyState === 1) client.close(1000, 'Session closed');
      } catch {
        // ignore
      }
    }
    entry.listeners.clear();
  }

  async attachGlobalTmux(ws: WebSocket): Promise<void> {
    // Share the session through tmux itself. Each viewer needs a complete initial
    // frame at its fitted size, even when another viewer has identical dimensions.
    this.attachLocalTerminal(ws);
  }

  attachDependencyTerminal(ws: WebSocket, cwd: string, commands: Set<string>): void {
    this.attachLocalTerminal(ws, { cwd, commands });
  }

  // Dependency commands need a fresh hub-local PTY, independent of the selected
  // project (which may be remote) and any foreground job in its session.
  private attachLocalTerminal(ws: WebSocket, deps?: { cwd: string; commands: Set<string> }): void {
    let size: { cols: number; rows: number } | undefined;
    let client: import('node-pty').IPty | undefined;
    const cleanup = () => {
      const proc = client;
      client = undefined;
      proc?.kill();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg?.type === 'input' && typeof msg.data === 'string') {
        client?.write(msg.data);
        return;
      }
      try {
        let command: string | undefined;
        if (msg?.type === 'resize') {
          const { cols, rows } = msg;
          if (![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 65535)) return;
          if (client) return client.resize(cols, rows);
          if (deps && !size) ws.send(JSON.stringify({ type: 'ready' }));
          size = { cols, rows };
          if (deps) return;
        } else if (deps && size && !client && msg?.type === 'start' && typeof msg.data === 'string') {
          // Never expose an arbitrary command runner or type into a shared shell.
          command = msg.data.trimEnd() as string;
          if (!command.split(' && ').every(part => deps.commands.has(part))) {
            ws.close(1008, 'Unknown dependency command');
            return;
          }
          ws.send(JSON.stringify({ type: 'data', data: '$ ' + command + '\r\n' }));
        } else {
          return;
        }
        // Load lazily and synchronously so subsequent frames cannot race startup.
        const nodePty: typeof import('node-pty') = createRequire(import.meta.url)('node-pty');
        const args = command ? ['-c', command] : ['new-session', '-A', '-s', 'niu-hub'];
        client = nodePty.spawn(command ? 'bash' : 'tmux', args, {
          name: 'xterm-256color',
          ...size,
          cwd: deps?.cwd ?? os.homedir(),
          env: { ...process.env, TERM: 'xterm-256color' },
        });
        client.onData((data) => {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'data', data }));
        });
        client.onExit(({ exitCode }) => {
          client = undefined;
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'exit', exitCode }));
            ws.close(1000, 'Terminal exited');
          }
        });
      } catch {
        ws.close(1011, 'Terminal PTY failed');
      }
    });
  }

  /** One shell per key: callers that arrive while it starts share it. */
  private startShell(key: string, project: ProjectConfig, cwdOverride: string | null, launchCwd?: string): Promise<ActivePty> {
    let pending = this.spawning.get(key);
    if (pending) return pending;
    pending = this.spawnShellPty(key, project, cwdOverride, launchCwd).then(entry => {
      if (this.spawning.get(key) !== pending) {
        entry.kill();
        throw new Error('Session closed');
      }
      this.spawning.delete(key);
      this.ptys.set(key, entry);
      return entry;
    }, error => {
      if (this.spawning.get(key) === pending) this.spawning.delete(key);
      throw error;
    });
    this.spawning.set(key, pending);
    return pending;
  }

  private wireSocket(entry: ActivePty, ws: WebSocket): void {
    // It may have closed while the shell started, and would then never be removed.
    if (ws.readyState !== 1) return;
    entry.listeners.add(ws);
    const history = entry.getScrollback();
    if (history) ws.send(JSON.stringify({ type: 'data', data: history }));

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'input' && typeof msg.data === 'string') entry.write(msg.data);
        else if (msg.type === 'resize' && msg.cols && msg.rows) entry.resize(Number(msg.cols), Number(msg.rows));
      } catch {
        // Ignore malformed frames
      }
    });
    ws.on('close', () => entry.listeners.delete(ws));
  }

  private async spawnShellPty(key: string, project: ProjectConfig, cwdOverride: string | null, launchCwd?: string): Promise<ActivePty> {
    const targetPath = cwdOverride || project.path;
    const localCwd = expandHome(targetPath);
    if (project.type === 'ssh' && !launchCwd) throw new Error('SSH launch folder required');
    const cwd = launchCwd ?? (fs.existsSync(localCwd) ? localCwd : os.homedir());
    const cmd = project.type === 'local' ? process.env.SHELL || 'zsh' : 'ssh';
    const args =
      project.type === 'local'
        ? ['-l', '-i']
        : ['-tt', ...buildSshArgs(project.sshAlias || project.host), `cd ${shellQuotePath(targetPath)} && exec zsh -l -i`];
    const env = domainEnv(project.domain, { ...process.env, TERM: 'xterm-256color' });
    return this.createProcessPty(key, cmd, args, cwd, env);
  }

  private async createProcessPty(key: string, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<ActivePty> {
    const listeners = new Set<WebSocket>();
    let scrollback = '';
    let size = { cols: 120, rows: 30 };
    const taps = new Set<CaptureSink>();
    const endCaptures = () => {
      for (const tap of [...taps]) tap.end('exited');
      taps.clear();
    };
    const broadcast = (chunk: string) => {
      scrollback = (scrollback + chunk).slice(-32_000);
      for (const tap of taps) tap.data(chunk);
      const payload = JSON.stringify({ type: 'data', data: chunk });
      for (const client of listeners) {
        if (client.readyState === 1) client.send(payload);
      }
    };

    try {
      const nodePty = await import('node-pty');
      const ptyProc = nodePty.spawn(cmd, args, {
        name: 'xterm-256color',
        ...size,
        cwd,
        env: env as Record<string, string>,
      });
      // A replaced or closed shell must not remove the entry that took its key.
      let entry: ActivePty | undefined;
      const forget = () => { if (this.ptys.get(key) === entry) this.ptys.delete(key); };
      ptyProc.onData(broadcast);
      ptyProc.onExit(() => {
        endCaptures();
        broadcast('\r\n[PTY exited]\r\n');
        forget();
      });
      return entry = {
        write: (d) => ptyProc.write(d),
        resize: (c, r) => {
          ptyProc.resize(c, r);
          size = { cols: c, rows: r };
          for (const tap of taps) tap.size(size);
        },
        kill: () => ptyProc.kill(),
        listeners,
        getScrollback: () => scrollback,
        size: () => size,
        taps,
      };
    } catch {
      scrollback = `[notice] node-pty unavailable; using stdio fallback for ${cmd}\r\n`;
      const child = spawn(cmd, args, { cwd, env });
      let entry: ActivePty | undefined;
      const forget = () => { if (this.ptys.get(key) === entry) this.ptys.delete(key); };
      // Writing after the shell closed raises EPIPE, which would end the hub if nothing listened.
      child.stdin.on('error', () => {});
      child.on('error', () => {
        endCaptures();
        broadcast('\r\n[Shell unavailable]\r\n');
        forget();
      });
      child.stdout.on('data', (b: Buffer) => broadcast(b.toString('utf8')));
      child.stderr.on('data', (b: Buffer) => broadcast(b.toString('utf8')));
      child.on('exit', () => {
        endCaptures();
        forget();
      });
      return entry = {
        write: (d) => { if (child.stdin.writable) child.stdin.write(d); },
        resize: () => {},
        kill: () => {
          child.kill();
        },
        listeners,
        getScrollback: () => scrollback,
        size: () => size,
        taps,
      };
    }
  }
}
