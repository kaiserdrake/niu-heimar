import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import type { McpConnection } from '../types.js';
import type { McpSecrets } from './secrets.js';
import { McpError } from './access.js';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT = 30_000;
const IDLE = 5 * 60_000;
type Packet = { jsonrpc: '2.0'; method: string; params: object; id?: number };
type ResponsePacket = { jsonrpc: string; id?: number; result?: unknown; error?: { code: number; message: string; data?: unknown } };

// Keep untrusted server text out of Error.message and logs. The proxy
// sanitizes the payload using the credentials of this particular client.
export class RpcFailure extends Error {
  constructor(readonly payload: NonNullable<ResponsePacket['error']>) { super('MCP server returned an RPC error'); }
}

function isReply(packet: unknown, id: number): packet is ResponsePacket {
  return !!packet && typeof packet === 'object' && !('method' in packet) &&
    'id' in packet && packet.id === id && ('result' in packet || 'error' in packet);
}
type Credentials = ReturnType<McpSecrets['credentials']>;
const failed = () => new McpError(502, 'MCP transport failed');

async function* lines(input: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of input) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      if (index > MAX_BYTES) throw failed();
      yield buffer.slice(0, index).trimEnd();
      buffer = buffer.slice(index + 1);
    }
    if (buffer.length > MAX_BYTES) throw failed();
  }
  if (buffer) yield buffer + decoder.decode();
}

async function httpResult(response: Response, id: number) {
  if (!response.body) throw failed();
  const reader = response.body.getReader();
  async function* chunks() {
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.byteLength;
      if (size > MAX_BYTES) throw failed();
      yield value;
    }
  }
  try {
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      let data: string[] = [];
      for await (const line of lines(chunks())) {
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (line || !data.length) continue;
        const packet = JSON.parse(data.join('\n'));
        if (isReply(packet, id)) return packet;
        data = [];
      }
      throw failed();
    }
    const parts: Uint8Array[] = [];
    for await (const chunk of chunks()) parts.push(chunk);
    return JSON.parse(Buffer.concat(parts).toString());
  } finally { void reader.cancel().catch(() => {}); }
}

// Exactly one outstanding RPC per session and connection. Invalidating an entry
// also cancels initialization and prevents queued work reaching a new server.
class Client {
  private child?: ChildProcessWithoutNullStreams;
  private output?: AsyncGenerator<string>;
  private controller = new AbortController();
  private version = '2025-03-26';
  private sessionId?: string;
  private sequence = 0;
  private initialized = false;
  private queue = Promise.resolve();
  private idle?: NodeJS.Timeout;
  private waiting = 0;

  constructor(readonly session: string, readonly config: McpConnection, readonly credentials: Credentials,
      private evict: () => void, private finishLater: (kill: () => void) => void) {}

  close(force = false) {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    clearTimeout(this.idle);
    this.evict();
    const child = this.child;
    child?.stdin.destroy();
    child?.stdout.destroy();
    child?.stderr.destroy();
    if (child?.pid) {
      const pid = child.pid;
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (process.platform === 'win32') child.kill(signal);
          else process.kill(-pid, signal);
        } catch { /* already exited */ }
      };
      if (force) kill('SIGKILL');
      else {
        kill('SIGTERM');
        // Keep a terminating group reachable during the grace period, even
        // after this client has been evicted from the active pool.
        this.finishLater(() => kill('SIGKILL'));
      }
    }
  }

  private async send(packet: Packet): Promise<ResponsePacket | undefined> {
    this.controller.signal.throwIfAborted();
    const body = JSON.stringify(packet);
    if (this.config.transport === 'stdio') {
      if (!this.child) {
        const child = this.child = spawn(this.config.command!, this.config.args ?? [], {
          shell: false, detached: process.platform !== 'win32', cwd: os.homedir(),
          env: { PATH: process.env.PATH, HOME: os.homedir(), LANG: process.env.LANG, ...this.credentials.env },
        });
        child.stderr.resume();
        child.on('error', () => this.close());
        child.stdin.on('error', () => this.close());
        child.stdout.on('error', () => this.close());
        child.on('exit', () => this.close());
        this.output = lines(child.stdout);
      }
      this.child.stdin.write(body + '\n');
      if (!packet.id) return;
      while (true) {
        const { value, done } = await this.output!.next();
        if (done) throw failed();
        if (!value) continue;
        const result = JSON.parse(value);
        if (isReply(result, packet.id)) return result;
        // Server request ids are independent of client request ids.
        if (result?.method && result.id != null) {
          const response = result.method === 'ping' ? { result: {} }
            : { error: { code: -32601, message: 'Method not supported' } };
          this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: result.id, ...response }) + '\n');
        }
      }
    }
    const headers = new Headers(this.credentials.headers);
    headers.set('Content-Type', 'application/json');
    headers.set('Accept', 'application/json, text/event-stream');
    headers.set('MCP-Protocol-Version', this.version);
    headers.delete('Mcp-Session-Id');
    if (this.sessionId) headers.set('Mcp-Session-Id', this.sessionId);
    const response = await fetch(this.config.url!, { method: 'POST', headers, body,
      signal: this.controller.signal, redirect: 'error' });
    if (!response.ok) throw failed();
    if (packet.method === 'initialize') this.sessionId = response.headers.get('mcp-session-id') ?? undefined;
    if (!packet.id) {
      await response.body?.cancel();
      return;
    }
    return httpResult(response, packet.id);
  }

  private async rpc(method: string, params: object) {
    const id = ++this.sequence;
    const reply = await this.send({ jsonrpc: '2.0', method, params, id });
    if (!isReply(reply, id) || reply.jsonrpc !== '2.0') throw failed();
    if (reply.error && Number.isInteger(reply.error.code) && typeof reply.error.message === 'string') {
      throw new RpcFailure(reply.error);
    }
    if (reply.error !== undefined || reply.result === undefined) throw failed();
    return reply.result;
  }

  request(method: string, params: object, check: () => void) {
    if (this.waiting >= 16) throw new McpError(429, 'MCP queue full');
    this.waiting++;
    clearTimeout(this.idle);
    const work = this.queue.then(async () => {
      check();
      const timeout = setTimeout(() => this.close(), TIMEOUT);
      try {
        if (!this.initialized) {
          const init = await this.rpc('initialize', { protocolVersion: this.version, capabilities: {},
            clientInfo: { name: 'niu-heimar', version: '1' } }) as { protocolVersion: string };
          if (!['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(init.protocolVersion)) throw failed();
          this.version = init.protocolVersion;
          await this.send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
          this.initialized = true;
        }
        check();
        const value = await this.rpc(method, params);
        this.controller.signal.throwIfAborted();
        check();
        return value;
      } catch (error) {
        if (error instanceof RpcFailure) {
          if (!this.initialized) this.sessionId = undefined;
          throw error;
        }
        // A revoked caller must not interrupt the next agent sharing the client.
        if (error instanceof McpError && error.statusCode < 500) throw error;
        this.close();
        throw error instanceof McpError ? error : failed();
      } finally { clearTimeout(timeout); }
    }).finally(() => {
      if (!--this.waiting && !this.controller.signal.aborted)
        this.idle = setTimeout(() => this.close(), IDLE).unref();
    });
    this.queue = work.then(() => {}, () => {});
    return work;
  }
}

export class McpPool {
  private clients = new Map<string, Client>();
  private closing = new Map<() => void, NodeJS.Timeout>();

  private finishLater = (kill: () => void) => {
    const timer = setTimeout(() => {
      this.closing.delete(kill);
      kill();
    }, 1000).unref();
    this.closing.set(kill, timer);
  };
  constructor(private secrets: McpSecrets) {}

  // Signal and exit handlers cannot wait for the normal SIGTERM grace period.
  shutdown() {
    for (const client of this.clients.values()) client.close(true);
    for (const [kill, timer] of this.closing) {
      clearTimeout(timer);
      kill();
    }
    this.closing.clear();
  }

  stop(session?: string, id?: string) {
    for (const client of this.clients.values()) {
      if ((!session || session === client.session) && (!id || id === client.config.id)) client.close();
    }
  }

  get(session: string, config: McpConnection) {
    const key = JSON.stringify([session, config.id]);
    let client = this.clients.get(key);
    if (client && client.config !== config) {
      client.close();
      client = undefined;
    }
    if (!client) {
      client = new Client(session, config, this.secrets.credentials(config), () => this.clients.delete(key), this.finishLater);
      this.clients.set(key, client);
    }
    return client;
  }
}
