import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerPairing, createPairingCode, hasPairedClient } from '../src/pairing.js';
import { HubDatabase } from '../src/db.js';
import { McpAccess } from '../src/mcp/access.js';
import { McpPool } from '../src/mcp/transport.js';
import { McpProxy } from '../src/mcp/proxy.js';
import { registerSessionMcpRoutes } from '../src/mcp/sessionRoutes.js';
import { loadConnections } from '../src/mcp/connections.js';
import { registerMcpRoutes } from '../src/mcp/routes.js';
import { McpSecrets } from '../src/mcp/secrets.js';
import type { McpConnection } from '../src/types.js';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-mcps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'mcps.json'), secretFile: path.join(dir, 'mcp-secrets.json') };
}

test('migration preserves ids, parses quoted arguments and is stable on reload', t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ servers: [
    { id: 'github' }, { id: 'obsidian-vault-mcp' },
    { id: 'notebooklm-mcp', name: 'Notebook', transport: 'stdio', workAllowed: true,
      command: 'npx -y "two words" \'\' escaped\\ space' },
    { id: 'mcp-1234', name: 'FAQ', transport: 'http', command: 'https://example.org/mcp' },
  ] }));
  const first = loadConnections(dir);
  assert.deepEqual(first.map(m => m.id), ['notebooklm-mcp', 'mcp-1234']);
  assert.equal(first[0].workAllowed, false);
  assert.deepEqual(first[0].args, ['-y', 'two words', '', 'escaped space']);
  assert.equal(first[1].url, 'https://example.org/mcp');
  assert.equal(first[1].command, undefined);
  const inode = fs.statSync(file).ino;
  assert.deepEqual(loadConnections(dir), first);
  assert.equal(fs.statSync(file).ino, inode);
  const invalid = JSON.stringify({ servers: [{ id: 'x', name: 'x', transport: 'stdio', command: 'one && two' }] });
  fs.writeFileSync(file, invalid);
  const warnings: string[] = [];
  assert.deepEqual(loadConnections(dir, line => warnings.push(line)), []);
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes('one && two'));
  assert.equal(fs.readFileSync(file, 'utf8'), invalid);
});

async function paired(t: TestContext, dir: string, app: ReturnType<typeof Fastify>) {
  const state = process.env.NIU_STATE_DIR;
  const mode = process.env.NIU_PAIRING_MODE;
  process.env.NIU_STATE_DIR = dir;
  delete process.env.NIU_PAIRING_MODE;
  t.after(() => {
    if (state === undefined) delete process.env.NIU_STATE_DIR;
    else process.env.NIU_STATE_DIR = state;
    if (mode === undefined) delete process.env.NIU_PAIRING_MODE;
    else process.env.NIU_PAIRING_MODE = mode;
  });
  const { code } = await createPairingCode();
  const result = await app.inject({ method: 'POST', url: '/api/pair/redeem', payload: { code } });
  return { cookie: 'niu_pair=' + result.cookies[0].value };
}

test('connection routes enforce WORK restrictions and never return stored credentials', async t => {
  const { dir, file, secretFile } = fixture(t);
  const app = Fastify();
  t.after(() => app.close());
  const removed: string[] = [];
  const connections: McpConnection[] = [];
  registerPairing(app);
  app.get('/api/fixture/client', async req => ({ paired: hasPairedClient(req) }));
  const stopped: string[] = [];
  registerMcpRoutes(app, dir, connections, {
    removeMcpConnection(id) { removed.push(id); }, revokeMcpGrants() {},
  }, new McpSecrets(secretFile), id => stopped.push(id));
  const headers = await paired(t, dir, app);
  const bearer = { authorization: 'Bearer ' + headers.cookie.slice('niu_pair='.length) };
  assert.equal((await app.inject({ url: '/api/fixture/client', headers: bearer })).json().paired, true);
  const url = '/api/mcps';
  const payload = { name: 'notebooklm-mcp', transport: 'http', url: 'https://example.org', workAllowed: true };
  const bare = { method: 'POST' as const, url, payload };
  assert.equal((await app.inject(bare)).statusCode, 401);
  assert.equal((await app.inject({ ...bare, headers: { authorization: 'Bearer ' + headers.cookie.slice(9) } })).statusCode, 401);
  process.env.NIU_PAIRING_MODE = 'off';
  assert.equal((await app.inject({ ...bare, headers })).statusCode, 403);
  delete process.env.NIU_PAIRING_MODE;
  for (const bad of [{ id: 'custom' }, { enabled: false }, { name: 'github' }, { url: 'file:///tmp' },
    { command: 'other' }, { headers: { token: 'plaintext' } }]) {
    assert.equal((await app.inject({ headers, method: 'POST', url, payload: { ...payload, ...bad } })).statusCode, 400);
  }
  fs.writeFileSync(secretFile, JSON.stringify({ 'notebooklm-mcp': { env: {}, headers: { Authorization: 'stale' } } }));
  const created = (await app.inject({ headers, method: 'POST', url, payload })).json();
  assert.deepEqual(removed, ['notebooklm-mcp']);
  assert.deepEqual(JSON.parse(fs.readFileSync(secretFile, 'utf8')), {});
  removed.length = 0;
  assert.equal(created.connections.length, 1);
  assert.equal(created.connections[0].workAllowed, false);
  assert.equal(created.builtins.length, 5);
  assert.deepEqual((await app.inject(url + '?domain=WORK')).json().connections, []);
  const item = url + '/notebooklm-mcp';
  assert.equal((await app.inject({ headers, method: 'PATCH', url: item, payload: { workAllowed: true } })).statusCode, 400);
  const put = (value: string | null) => app.inject({ headers, method: 'PUT', url: item + '/secrets',
    payload: { headers: { Authorization: value } } });
  const saved = await put('private-value');
  assert.equal(saved.statusCode, 200);
  assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
  const read = await app.inject(url);
  assert.deepEqual(read.json().connections[0].secrets.headers, [{ key: 'Authorization', hasSecret: true }]);
  for (const text of [saved.body, read.body, fs.readFileSync(file, 'utf8')]) assert.ok(!text.includes('private-value'));
  assert.equal((await put(null)).statusCode, 200);
  assert.ok(!fs.readFileSync(secretFile, 'utf8').includes('private-value'));
  await put('private-value');
  stopped.length = 0;
  const changed = await app.inject({ headers, method: 'PATCH', url: item, payload: { url: 'https://new.example.org' } });
  assert.equal(changed.json().connections[0].secrets.headers[0].hasSecret, false);
  assert.deepEqual(stopped, ['notebooklm-mcp']);
  assert.deepEqual(removed, ['notebooklm-mcp']);
  removed.length = 0;
  await put('private-value');
  assert.equal((await app.inject({ headers, method: 'DELETE', url: item })).statusCode, 200);
  assert.deepEqual(removed, ['notebooklm-mcp']);
  assert.deepEqual(JSON.parse(fs.readFileSync(secretFile, 'utf8')), {});
  assert.deepEqual(loadConnections(dir), []);
});

test('selection requires confirmation, workers need grants, revocation affects live proxy calls', async t => {
  const { dir, secretFile } = fixture(t);
  const app = Fastify();
  const db = new HubDatabase(dir);
  const config: McpConnection = {
    id: 'echo', name: 'echo', description: '', transport: 'stdio', command: process.execPath,
    enabled: true, workAllowed: false, createdAt: new Date().toISOString(),
    args: ['-e', `
      require('node:readline').createInterface({input: process.stdin}).on('line', line => {
        const { method, id, params } = JSON.parse(line);
        if (!method || !id) return;
        console.log(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }));
        if (params?.name === 'fail') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602,
            message: 'Invalid argument ' + process.env.EXAMPLE, data: { credential: process.env.EXAMPLE } } }));
          return;
        }
        const result = method === 'initialize' ? { protocolVersion: '2025-03-26' }
          : method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: process.env.EXAMPLE }] };
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });`],
  };
  const secrets = new McpSecrets(secretFile);
  const update = secrets.update(config, { env: { EXAMPLE: 'fixture-secret', FLAG: 'e' } });
  update.save();
  const connections = [update.next];
  const pool = new McpPool(secrets);
  db.onMcpSessionInvalidated = session => pool.stop(session);
  t.after(async () => { pool.stop(); await app.close(); db.db.close(); });
  const access = new McpAccess(db, connections, () => ({ domain: 'PERSONAL' }), (s, c) => pool.stop(s, c));
  const proxy = new McpProxy(access, pool, () => {});
  registerPairing(app);
  registerMcpRoutes(app, dir, connections, db, secrets, id => pool.stop(undefined, id));
  registerSessionMcpRoutes(app, access, proxy, () => {});
  const headers = await paired(t, dir, app);
  db.createSession({ id: 's', title: 'test', projectId: 'p', projectDomain: 'PERSONAL',
    worktreeEnabled: false, worktreeBranch: null, worktreePath: null });
  for (const id of ['lead', 'worker']) {
    db.upsertAgentRun({ id, sessionId: 's', herdrId: id, parentAgentId: id === 'lead' ? null : 'lead',
      role: id === 'lead' ? 'orchestrator' : 'developer', name: id, status: 'idle',
      provider: 'claude', model: 'default', summary: '' });
  }
  const lead = access.issue('s', 'lead');
  const worker = access.issue('s', 'worker');
  assert.ok(!JSON.stringify(db.db.prepare('SELECT * FROM agent_tokens').all()).includes(lead));
  const url = '/api/sessions/s/mcps/requests';
  const request = (token: string) => app.inject({ method: 'POST', url,
    headers: { 'x-niu-agent-token': token }, payload: { connectionId: 'echo', reason: 'test' } });
  assert.equal((await request(worker)).statusCode, 403);
  const rid = (await request(lead)).json().request.id;
  assert.deepEqual(access.state('s').selected, []);
  const decision = { method: 'POST' as const, url: url + '/' + rid, payload: { decision: 'confirm' } };
  assert.equal((await app.inject(decision)).statusCode, 401);
  assert.equal((await app.inject({ ...decision, headers })).statusCode, 200);
  assert.deepEqual(access.state('s').selected, ['echo']);
  await assert.rejects(proxy.call(worker, 'echo', 'echo'), /denied/);
  access.grant(lead, 's', 'worker', ['echo']);
  const listing = JSON.stringify(await proxy.tools(worker));
  assert.ok(!listing.includes('inputSchema'));
  assert.ok(listing.includes('"name":"echo"'));
  assert.ok(JSON.stringify(await proxy.tools(worker, 'echo', 'echo')).includes('inputSchema'));
  const client = pool.get('s', connections[0]);
  const failure = await app.inject({ method: 'POST', url: '/api/mcp/call',
    headers: { 'x-niu-agent-token': worker }, payload: { connection: 'echo', tool: 'fail' } });
  assert.equal(failure.statusCode, 422);
  assert.equal(failure.json().error.code, -32602);
  assert.ok(failure.body.includes('Invalid argument'));
  assert.ok(!failure.body.includes('fixture-secret'));
  assert.equal(pool.get('s', connections[0]), client);
  const call = await proxy.call(worker, 'echo', 'echo');
  assert.ok(JSON.stringify(call).includes('[REDACTED]'));
  assert.ok(!JSON.stringify(call).includes('fixture-secret'));
  const restore = access.captureRestartGrants('s', 'worker');
  db.deleteAgentRun('worker');
  assert.equal(pool.get('s', connections[0]), client);
  assert.throws(() => access.authenticate(worker), /Invalid/);
  db.upsertAgentRun({ id: 'replacement', sessionId: 's', herdrId: 'replacement', parentAgentId: 'lead',
    role: 'developer', name: 'worker', status: 'idle', provider: 'claude', model: 'default', summary: '' });
  restore('replacement');
  assert.deepEqual(access.grants('s', 'replacement'), ['echo']);
  await app.inject({ method: 'PATCH', url: '/api/mcps/echo', headers, payload: { enabled: false } });
  assert.deepEqual(access.grants('s', 'replacement'), []);
  await assert.rejects(proxy.call(lead, 'echo', 'echo'), /denied/);
});

test('HTTP sessions are scoped, and invalidated clients never resume old MCP sessions', async t => {
  const { secretFile } = fixture(t);
  const secrets = new McpSecrets(secretFile);
  const update = secrets.update({
    id: 'http', name: 'http', transport: 'http', url: 'https://example.org/mcp',
    description: '', enabled: true, workAllowed: false, createdAt: new Date().toISOString(),
  }, { headers: { Authorization: 'Bearer fixture' } });
  update.save();
  const pool = new McpPool(secrets);
  t.after(() => pool.stop());
  let initializations = 0;
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get('Authorization'), 'Bearer fixture');
    assert.equal(options.redirect, 'error');
    const { method, id } = JSON.parse(String(options.body));
    if (method === 'initialize') {
      assert.equal(headers.has('mcp-session-id'), false);
      return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26' } },
        { headers: { 'Mcp-Session-Id': 'client-' + ++initializations } });
    }
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    seen.push(headers.get('mcp-session-id')!);
    const data = JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } });
    const request = JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });
    return new Response('data: ' + request + '\n\nevent: message\ndata: ' + data + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const list = (id: string) => pool.get(id, update.next).request('tools/list', {}, () => {});
  await list('one');
  await list('two');
  await list('one');
  pool.stop(undefined, 'http');
  await list('one');
  assert.deepEqual(seen, ['client-1', 'client-2', 'client-1', 'client-3']);
});

test('bad legacy rows survive migration and subsequent API writes without being exposed', async t => {
  const { dir, file, secretFile } = fixture(t);
  const app = Fastify();
  t.after(() => app.close());
  const good = { id: 'good', name: 'Good', transport: 'stdio', command: 'node foo.js' };
  const bad = [
    { ...good, id: 'extra', unknown: 'private-value' },
    { ...good, id: 'path', command: '"a path with spaces" arg' },
    { ...good, id: 'variable', command: '$HOME/bin/mcp' },
    { ...good, id: 'reserved', name: 'github' },
    { ...good, id: 'ambiguous', transport: 'http', url: 'https://example.org' },
  ];
  const original = JSON.stringify({ servers: [...bad, good] });
  fs.writeFileSync(file, original);
  const warnings: string[] = [];
  const connections = loadConnections(dir, line => warnings.push(line));
  assert.deepEqual(connections.map(c => c.id), ['good']);
  assert.equal(warnings.length, bad.length);
  assert.ok(!warnings.join('').includes('private-value'));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  registerPairing(app);
  registerMcpRoutes(app, dir, connections, { removeMcpConnection() {}, revokeMcpGrants() {} },
    new McpSecrets(secretFile), () => {});
  const headers = await paired(t, dir, app);
  const result = await app.inject({ headers, method: 'PATCH', url: '/api/mcps/good', payload: { enabled: false } });
  assert.equal(result.statusCode, 200);
  assert.ok(!result.body.includes('private-value'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).servers.slice(1), bad);
});
