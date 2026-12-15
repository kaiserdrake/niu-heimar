import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { ProviderRegistry } from '../src/providers.js';

test('the Ollama key is sent as a bearer token, and a refusal is reported as one', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer good') return void res.writeHead(401).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'gateway-model' }] }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-ollama-'));
  t.after(() => {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(
    path.join(root, 'config/providers.json'),
    JSON.stringify({ providers: [{ id: 'ollama', name: 'Ollama', transport: 'ollama-http', baseUrl, enabled: true }] })
  );
  const fetched = (key: string) => new ProviderRegistry(root, {} as never, false, key).fetchModels('ollama');

  assert.match(JSON.stringify(await fetched('good')), /gateway-model/);
  assert.match(JSON.stringify(await fetched('')), /API key required/);
  assert.match(JSON.stringify(await fetched('bad')), /API key rejected/);
});
