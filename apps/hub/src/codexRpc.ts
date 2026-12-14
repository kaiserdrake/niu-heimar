import { spawn } from 'node:child_process';
import { buildHcEnv } from './herdr.js';

/** One-shot JSON-RPC exchange with `codex app-server`; Codex handles its own auth and token refresh. */
export function codexRequest<T>(method: string, params?: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], env: buildHcEnv() });
    let buffer = '';
    let settled = false;
    const finish = (err: Error | null, result?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve(result as T);
    };
    const timer = setTimeout(() => finish(new Error(`Codex ${method} timed out`)), 10_000);
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);

    child.on('error', (err) => finish(err));
    child.on('exit', (code) => finish(new Error(`codex app-server exited (${code}) before replying`)));
    child.stdin.on('error', (err) => finish(err));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        let message: { id?: number; result?: T; error?: { message?: string } };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id === 1) {
          send({ method: 'initialized' });
          send({ id: 2, method, params });
        } else if (message.id === 2) {
          if (message.error) finish(new Error(message.error.message || `Codex ${method} failed`));
          else finish(null, message.result);
        }
      }
    });

    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'niu-heimar', title: 'niu-heimar', version: '1.0.0' } } });
  });
}
