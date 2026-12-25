import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { buildHcEnv, type HcTerminalInfo } from './herdr.js';

export interface HcHello {
  generation: number;
  version: string;
  core: { id: string; name: string };
  framed: boolean;
  methods: string[];
  features: string[];
}

export interface HcShellOptions {
  name: string;
  cwd: string;
  labels: Record<string, string>;
  size?: { cols: number; rows: number };
}

export type HcTerminal = HcTerminalInfo & {
  created_ms: number;
  screen: string;
  cols: number;
  rows: number;
  keep?: boolean;
};

export class HcRpcError extends Error {
  constructor(message: string, readonly code: number, readonly kind: string, readonly hint?: string) {
    super(message);
    this.name = 'HcRpcError';
  }
}

// Plain mode permits a direct call without hello. Scope each connection to one
// request so a disconnect never replays a mutation or strands a pending call.
export class HcRpc {
  constructor(
    private readonly connect: () => ChildProcessWithoutNullStreams =
      () => spawn(process.env.HERDR_BIN || 'hc', ['connect'], { env: buildHcEnv() }),
    private readonly timeoutMs = 15_000,
  ) {}

  private async call<T>(method: string, params: object): Promise<T> {
    const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const child = this.connect();
    const lines = createInterface({ input: child.stdout });
    try {
      return await new Promise<T>((resolve, reject) => {
        child.once('error', reject);
        child.stdin.on('error', reject);
        child.stderr.resume();
        lines.on('error', reject);
        lines.once('close', () => reject(new Error('hc connect closed before ' + method + ' replied')));
        lines.on('line', line => {
          try {
            const reply = JSON.parse(line);
            if (reply?.jsonrpc !== '2.0') throw new Error('Invalid hc response');
            if (reply.id === undefined && typeof reply.method === 'string') return;
            if (reply.id !== 1) throw new Error('Unexpected hc response id');
            if (reply.error) {
              const { message, code, data } = reply.error;
              throw new HcRpcError(message, code, data?.kind ?? 'unknown', data?.hint);
            }
            if (!reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) {
              throw new Error('Missing hc result for ' + method);
            }
            const result = reply.result;
            if ((method.startsWith('doc.') && (!Number.isSafeInteger(result.version) || result.version < 0)) ||
                (method === 'doc.get' && !('value' in result)) ||
                ((method === 'terminal.run' || method === 'terminal.label') && typeof result.address !== 'string') ||
                (method === 'hello' && (result.generation !== 1 || result.framed !== false))) {
              throw new Error('Invalid hc result for ' + method);
            }
            resolve(result);
          } catch (error) {
            reject(error);
          }
        });
        const timer = setTimeout(() => reject(new Error('hc timeout on ' + method)), this.timeoutMs);
        lines.once('close', () => clearTimeout(timer));
        child.stdin.write(request + '\n');
      });
    } finally {
      lines.close();
      child.stdin.destroy();
      child.kill(); // Only the local stdio bridge.
    }
  }

  hello() {
    return this.call<HcHello>('hello', { generation: 1, framed: false });
  }

  private documentsReady = false;

  async checkDocuments() {
    if (this.documentsReady) return;
    const { methods } = await this.hello();
    if (!Array.isArray(methods) || !methods.includes('doc.get') || !methods.includes('doc.set')) {
      throw new Error('Update herdr-core: `hc update`');
    }
    this.documentsReady = true;
  }

  // hc 0.1.23 projects `ls --json` to a display summary without labels.
  // Membership, ancestry and cleanup require the complete, unfiltered RPC snapshot.
  async terminalList() {
    const { terminals, hidden_finished } = await this.call<{ terminals: HcTerminal[]; hidden_finished: number }>(
      'terminal.list', { all: true });
    if (hidden_finished !== 0 || !Array.isArray(terminals) || terminals.some(t =>
      !t || typeof t.address !== 'string' || !t.address || !['live', 'finished'].includes(t.state) ||
      !t.labels || typeof t.labels !== 'object' || Array.isArray(t.labels) ||
      Object.values(t.labels).some(value => typeof value !== 'string') ||
      (t.parent !== null && (typeof t.parent !== 'string' || !t.parent)))) {
      throw new Error('Incomplete hc terminal snapshot');
    }
    return terminals;
  }

  private listing?: ReturnType<HcRpc['terminalList']>;

  /** `terminalList` for read-only views: callers arriving while one runs share its result. */
  sharedTerminalList() {
    return this.listing ??= this.terminalList().finally(() => { this.listing = undefined; });
  }

  terminalRun({ name, cwd, labels, size }: HcShellOptions) {
    return this.call<HcTerminal>('terminal.run', {
      name, cwd, labels, size, keep: true, no_parent: true, no_notify: true,
    });
  }

  terminalLabel(terminal: string, labels: Record<string, string>) {
    return this.call<HcTerminal>('terminal.label', { terminal, labels });
  }

  docGet(name: string) {
    return this.call<{ value: unknown; version: number }>('doc.get', { name });
  }

  docSet(name: string, value: unknown, version: number) {
    return this.call<{ version: number }>('doc.set', { name, value, version });
  }
}
