import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { HcRpcError, type HcShellOptions, type HcTerminal } from '../src/hcRpc.js';
import { registerPairing } from '../src/pairing.js';
import { detachFilter, registerPtyRoutes, requireSessionAgent } from '../src/ptyRoutes.js';
import { PtySessions, reconcile } from '../src/ptySessions.js';
import type { PtyDocument } from '../src/ptyLayout.js';

function terminal(address: string, labels: Record<string, string> = {}): HcTerminal {
  return { address, labels, parent: null, state: 'live', name: 'dev.' + address.slice(1), cwd: '/', argv: ['/usr/bin/zsh'],
    pid: 42, screen: '', created_ms: 1, cols: 90, rows: 25 };
}
const labels = { 'niu.pty': 'pty-a', 'niu.domain': 'PERSONAL' };
const browser = { origin: 'http://localhost:8765', host: 'localhost:8765' };
const wsPath = '/ws/pty/t1';

async function fixture(t: TestContext, pairing = false) {
  const app = Fastify();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-api-'));
  const env = { HERDR_BIN: path.join(home, 'no-live-hc'), NIU_STATE_DIR: home, XDG_CONFIG_HOME: home, NIU_PAIRING_MODE: pairing ? 'all' : 'off' };
  const prior = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    await app.close();
    for (const key of Object.keys(env)) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  await app.register(websocket);
  registerPairing(app);
  const terms: HcTerminal[] = [];
  const runs: HcShellOptions[] = [];
  const kills: string[] = [];
  const writes: string[] = [];
  const sizes: unknown[] = [];
  const state = {
    version: 0, doc: null as PtyDocument | null, conflicts: 0, attempts: 0,
    blocked: false, changes: 0, lists: 0, gets: 0, failList: false,
    exit: (_: { exitCode: number }) => {},
  };
  const bridge = {
    async getTerminal(id: string) { state.gets++; return terms.find(x => x.address === id) ?? null; },
    async killTerminal(id: string) {
      kills.push(id);
      terms.find(x => x.address === id)!.state = 'finished';
      return true;
    },
  };
  const rpc = {
    async checkDocuments() {},
    async terminalList() {
      state.lists++;
      if (state.failList) throw new Error('core unavailable');
      return structuredClone(terms);
    },
    async docGet() { return { version: state.version, value: structuredClone(state.doc) }; },
    async docSet(key: string, doc: PtyDocument, version: number) {
      assert.equal(key, 'niu.pty');
      state.attempts++;
      if (state.conflicts-- > 0 || state.version !== version) {
        state.version++;
        throw new HcRpcError('stale', -32000, 'conflict');
      }
      state.doc = structuredClone(doc);
      return { version: ++state.version };
    },
    async terminalRun(options: HcShellOptions) {
      runs.push(options);
      const term = { ...terminal('t' + (terms.length + 1), options.labels), name: options.name };
      terms.push(term);
      return term;
    },
    async terminalLabel(id: string, labels: Record<string, string>) {
      const term = terms.find(x => x.address === id)!;
      term.labels = { ...term.labels, ...labels };
      return term;
    },
  };
  const changed = () => { state.changes++; };
  const blocked = () => state.blocked;
  const isAgent = (id: string) => id === 't99';
  const sessions = new PtySessions(bridge, changed, blocked, isAgent, rpc);
  const event = registerPtyRoutes(app, { bridge, blocked, changed, isAgent,
    spawn(address, size) {
      assert.equal(address, 't1');
      sizes.push(size);
      const disposable = { dispose() {} };
      return {
        kill() {}, resize(cols, rows) { sizes.push({ cols, rows }); },
        write(s) { writes.push(String(s)); },
        onData() { return disposable; },
        onExit(handler) { state.exit = handler; return disposable; },
      };
    },
  }, sessions);
  app.get('/ws/hc/:herdrId', { websocket: true }, ws => ws.close());
  app.post('/api/hc/:herdrId/stage', async () => ({}));
  app.delete('/api/sessions/:id/agents/:herdrId', async () => ({}));
  for (const suffix of ['keys', 'interrupt']) app.post('/api/sessions/:id/agents/:herdrId/' + suffix, async () => ({}));
  await app.ready();
  async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', route: string,
                      body?: Record<string, unknown>, status = 200, domain?: string) {
    const res = await app.inject({ method, url: '/api/pty/' + route + (domain ? '?domain=' + domain : ''), headers: browser, payload: body });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  }
  return { app, state, terms, runs, kills, sessions, event, call, sizes, writes, home };
}

test('rebuild from labels, exclude agents and finished shells, collapse closed leaves', () => {
  const doc = reconcile({ v: 1, sessions: [] }, [terminal('t1', labels), terminal('t2', labels),
    terminal('t3', { ...labels, session: 'sess-a' }), { ...terminal('t4', labels), state: 'finished' }]);
  assert.equal(doc.sessions[0].slug, 'dev');
  assert.equal(doc.sessions[0].tabs.length, 2);
  doc.sessions[0].tabs[0].root = { type: 'row', children: doc.sessions[0].tabs.map(tab => tab.root) };
  doc.sessions[0].tabs.pop();
  reconcile(doc, [terminal('t2', labels)]);
  assert.deepEqual(doc.sessions[0].tabs[0].root, { terminal: 't2' });
  reconcile(doc, []);
  assert.deepEqual(doc.sessions, []);
});

test('serialized creation, bounded CAS retries, list failure preserves the last good document', async t => {
  const { call, state, runs, sessions } = await fixture(t);
  state.conflicts = 2;
  await Promise.all(['alpha', 'beta'].map(name => call('POST', 'sessions', { name })));
  assert.equal(runs.length, 2);
  assert.equal(state.doc!.sessions.length, 2);
  assert.equal(state.attempts, 4);
  state.failList = true;
  await assert.rejects(sessions.request(), /unavailable/);
  state.failList = false;
  state.conflicts = 5;
  await call('PATCH', 'sessions/' + state.doc!.sessions[0].id, { version: state.version, preset: 'grid-2x2' }, 409);
  assert.equal(state.attempts, 9);
  assert.equal(state.doc!.sessions.length, 2);
});

test('split, preset, resize, stale same-tab refusal, moves, labels and explicit deletes', async t => {
  const { call, state, runs, terms, kills } = await fixture(t);
  const first = await call('POST', 'sessions', { name: 'My dev', size: { cols: 95, rows: 23 } });
  const sid = 'sessions/' + first.sessionId, tab = 'tabs/' + first.tabId;
  assert.equal(runs[0].name, 'my-dev.1');
  assert.deepEqual(runs[0].size, { cols: 95, rows: 23 });
  await call('POST', tab + '/terminals', { version: first.version, beside: 't1', direction: 'column' });
  const stale = await call('DELETE', 'terminals/t1', { version: first.version }, 409);
  assert.equal(stale.code, 'pty_conflict');
  assert.deepEqual(kills, []);
  await call('PATCH', tab, { version: state.version, root: { terminal: 't1' } }, 400);
  await call('PATCH', tab, { version: state.version, name: 'Server', preset: 'split-h' });
  const resized = await call('PATCH', tab, { version: state.version, resize: { path: [], weights: [35, 65] } });
  assert.equal(resized.sessions[0].tabs[0].root.children[1].weight, 65);
  const other = await call('POST', sid + '/tabs', { version: state.version, name: 'Other' });
  await call('PATCH', 'terminals/t1', { version: resized.version, title: 'npm' });
  await call('PATCH', 'terminals/t1', { version: state.version, tabId: other.tabId });
  await call('PATCH', sid, { version: state.version, name: 'Renamed' });
  assert.equal(terms[0].labels.where, 'Renamed / Other');
  const target = await call('POST', 'sessions', { name: 'Target' });
  await call('PATCH', tab, { version: state.version, sessionId: target.sessionId });
  assert.equal(terms[1].labels['niu.pty'], target.sessionId);
  await call('DELETE', tab, { version: state.version });
  await call('DELETE', sid, { version: state.version });
  const last = await call('DELETE', 'terminals/t4', { version: state.version });
  assert.deepEqual(last.sessions, []);
  assert.deepEqual(kills.sort(), ['t1', 't2', 't3', 't4']);
});

test('created shell survives refresh, old domain parameters and v1 documents', async t => {
  const { call, runs, terms, state } = await fixture(t);
  const created = await call('POST', 'sessions', { name: 'Dev', domain: 'WORK' }, 200, 'PERSONAL');
  assert.equal('env' in runs[0], false);
  assert.deepEqual(runs[0].labels, { 'niu.pty': created.sessionId, where: 'Dev / Shell' });
  const refreshed = await call('GET', 'sessions');
  assert.deepEqual(refreshed.sessions, created.sessions);
  assert.equal(refreshed.version, created.version);
  Object.assign(state.doc!.sessions[0], { domain: 'PERSONAL' });
  terms[0].labels['niu.domain'] = 'WORK';
  terms.push(terminal('t2', { 'niu.pty': 'pty-b' }));
  const all = await call('GET', 'sessions', undefined, 200, 'EXTRAS');
  assert.deepEqual(all.sessions[0], created.sessions[0]);
  assert.equal(all.sessions.length, 2);
  assert.equal(terms[0].labels['niu.domain'], 'WORK');
  assert.deepEqual((await call('GET', 'sessions')).sessions, all.sessions);
});

test('adopting from an empty page creates just the session around the selected terminal', async t => {
  const { call, terms, runs } = await fixture(t);
  terms.push(terminal('t1', { 'herdr.space': 'a', 'niu.domain': 'PERSONAL' }));
  const { version } = await call('GET', 'sessions');
  assert.deepEqual((await call('GET', 'adoptable')).terminals, [{ address: 't1', name: 'dev.1', cwd: '/' }]);
  const adopted = await call('POST', 'adopt', { address: 't1', version });
  assert.equal(adopted.sessions[0].tabs[0].root.terminal, 't1');
  assert.equal(adopted.address, 't1');
  assert.equal(terms[0].labels['niu.pty'], adopted.sessionId);
  assert.equal(terms[0].labels['herdr.space'], 'a');
  assert.deepEqual((await call('GET', 'adoptable')).terminals, []);
  assert.deepEqual((await call('GET', 'sessions')).sessions, adopted.sessions);
  assert.deepEqual(runs, []);
});

test('the adoption POST rechecks ownership after the picker opens', async t => {
  const { call, terms, state } = await fixture(t);
  terms.push(terminal('t1'), { ...terminal('t2'), parent: 't1' });
  assert.equal((await call('GET', 'adoptable')).terminals.length, 2);
  terms[0].labels.session = 'sess-late';
  await call('POST', 'adopt', { version: 0, address: 't2' }, 404);
  assert.deepEqual(terms[1].labels, {});
  assert.equal(state.attempts, 0);
});

test('cross-domain adoption and legacy terminal guards', async t => {
  const { app, call, terms } = await fixture(t);
  terms.push(terminal('t1', labels), terminal('t2', { 'niu.domain': 'WORK' }), terminal('t3', { session: 'sess-a' }));
  const { version } = await call('GET', 'sessions');
  await call('POST', 'sessions/pty-a/adopt', { version, address: 't3' }, 404);
  await call('POST', 'sessions/pty-a/adopt', { version, address: 't2' }, 200, 'WORK');
  assert.equal(terms[1].labels['niu.pty'], 'pty-a');
  assert.equal(terms[1].labels['niu.domain'], 'WORK');
  for (const suffix of ['', '/keys', '/interrupt']) {
    const reply = await app.inject({ method: suffix ? 'POST' : 'DELETE', url: '/api/sessions/s/agents/t1' + suffix });
    assert.equal(reply.statusCode, 409);
  }
  await assert.rejects(app.injectWS('/ws/hc/t1'), /409/);
  await assert.rejects(app.injectWS('/ws/pty/t3?domain=PERSONAL'), /404/);
  (await app.injectWS('/ws/pty/t1?domain=WORK')).terminate();
});

test('default pairing protects both API and websocket before hc access', async t => {
  const { app, call } = await fixture(t, true);
  await call('GET', 'sessions', undefined, 401);
  await call('GET', 'adoptable', undefined, 401);
  await assert.rejects(app.injectWS(wsPath, { headers: browser, socket: new Socket() }), /401/);
});

test('origin and lock guards', async t => {
  const { app, call, state, terms, kills } = await fixture(t);
  terms.push(terminal('t1', labels));
  await assert.rejects(app.injectWS(wsPath, { headers: { origin: 'https://evil.example' } }), /403/);
  await assert.rejects(app.injectWS(wsPath, { headers: { origin: 'https://other.tailnet.ts.net' } }), /403/);
  state.blocked = true;
  await assert.rejects(app.injectWS(wsPath), /423/);
  await call('POST', 'sessions', { name: 'blocked' }, 423);
  await call('GET', 'sessions');
  assert.deepEqual(kills, []);
  await call('POST', 'adopt', { address: 't2', version: state.version }, 423);
  await call('POST', 'terminals/t1/keys', { keys: 'ctrl+\\' }, 423);
});

test('fresh browser size on each attach, paste filtering, detach versus final exit and event refresh', async t => {
  const { app, terms, sizes, writes, state, event } = await fixture(t);
  terms.push(terminal('t1', labels));
  for (const cols of [90, 110]) {
    const ws = await app.injectWS(wsPath, { headers: browser });
    const frames: string[] = [];
    ws.on('message', raw => frames.push(JSON.parse(raw.toString()).type));
    assert.equal(sizes.length, cols === 90 ? 0 : 1);
    ws.send(JSON.stringify({ type: 'resize', cols, rows: 24 }));
    ws.send(JSON.stringify({ type: 'input', data: 'ab\x1ccd' }));
    await delay(15);
    assert.deepEqual(sizes.at(-1), { cols, rows: 24 });
    assert.equal(writes.at(-1), 'abcd');
    const closed = once(ws, 'close');
    if (cols === 110) terms[0].state = 'finished';
    state.exit({ exitCode: 0 });
    await closed;
    assert.deepEqual(frames, cols === 90 ? [] : ['exit']);
  }
  event({ type: 'snapshot', terminals: terms });
  event({ type: 'restarted', terminal: 't1' });
  await delay(550);
  assert.ok(state.changes > 0);
  assert.equal(detachFilter('detach_key = "ctrl+]"')('a\x1cb\x1dc'), 'a\x1cbc');
  assert.equal(detachFilter('detach_key = "escape"')('a\0b\x1cc'), 'a\0bc');
  assert.equal(detachFilter('')('abc\x1b[92;5u\x1b[27;5;92~xyz'), 'abcxyz');
});

test('missing agent deletion and PTY staging independent of domain', async t => {
  const { app, terms, state } = await fixture(t);
  terms.push(terminal('t1', labels), terminal('t2', { session: 's' }));
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/sessions/s/agents/gone' })).statusCode, 200);
  const stage = async (target: string) => (await app.inject({ method: 'POST', url: '/api/hc/' + target })).statusCode;
  assert.equal(await stage('t1/stage'), 200);
  assert.equal(await stage('t1/stage?domain=WORK'), 200);
  assert.equal(await stage('t1/stage?domain=PERSONAL'), 200);
  assert.equal(await stage('t2/stage'), 200);
  assert.equal(await stage('t2/stage?pty=1'), 404);
  state.blocked = true;
  assert.equal(await stage('t1/stage?pty=1'), 423);
  assert.equal(await stage('t1/stage'), 423);
});

test('agents, descendants and uncertain ancestry cannot be adopted or reached even with PTY labels', async t => {
  const { app, terms, call, kills } = await fixture(t);
  terms.push(terminal('t1', labels), { ...terminal('t2', { session: 's' }), state: 'finished' },
    terminal('t99'), { ...terminal('t3'), parent: 't2' }, { ...terminal('t4'), parent: 't3' },
    { ...terminal('t5'), parent: 't99' }, terminal('t6'), { ...terminal('t7'), parent: 't8' },
    { ...terminal('t8'), parent: 't7' }, { ...terminal('t9'), parent: 'tmissing' }, terminal('t10', { session: '' }));
  const { version } = await call('GET', 'sessions');
  assert.deepEqual((await call('GET', 'adoptable')).terminals.map((t: HcTerminal) => t.address), ['t6']);
  for (const address of ['t4', 't5', 't7', 't9', 't10', 't99']) {
    await call('POST', 'sessions/pty-a/adopt', { version, address }, 404);
    await call('POST', 'adopt', { version, address }, 404);
    terms.find(t => t.address === address)!.labels['niu.pty'] = 'pty-a';
    await assert.rejects(app.injectWS('/ws/pty/' + address), /404/);
    await call('POST', 'terminals/' + address + '/keys', { keys: 'ctrl+\\' }, 404);
    await call('DELETE', 'terminals/' + address, { version }, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/api/hc/' + address + '/stage?pty=1' })).statusCode, 404);
  }
  assert.deepEqual((await call('GET', 'sessions')).terminals.map((t: HcTerminal) => t.address), ['t1']);
  assert.deepEqual(kills, []);
});

test('concurrent reads share a snapshot and reuse live foreground argv from terminal.list', async t => {
  const { terms, sessions, state } = await fixture(t);
  const foreground = { name: 'vim', pid: 77, argv: ['vim', 'notes'] };
  terms.push({ ...terminal('t1', labels), foreground }, { ...terminal('t2', labels), foreground: null });
  const first = sessions.request();
  await Promise.resolve();
  const burst = Array.from({ length: 100 }, () => sessions.request());
  const results = await Promise.all([first, ...burst]);
  assert.equal(state.lists, 2);
  assert.equal(state.gets, 0);
  assert.deepEqual(results.at(-1)!.terminals[0].foreground, foreground);
});

test('only PTY events schedule a single trailing change per half second', async t => {
  const { event, state } = await fixture(t);
  event({ type: 'snapshot', terminals: [terminal('t2')] });
  event({ type: 'doc' });
  event({ type: 'labels', terminal: 't2', data: { labels: { session: 's' } } });
  event({ type: 'title', terminal: 't2' });
  await delay(550);
  assert.equal(state.changes, 0);
  event({ type: 'created', terminal: 't1', data: { labels } });
  for (let i = 0; i < 50; i++) event({ type: 'status', terminal: 't1' });
  await delay(200);
  assert.equal(state.changes, 0);
  await delay(350);
  assert.equal(state.changes, 1);
  event({ type: 'removed', terminal: 't1' });
  await delay(550);
  assert.equal(state.changes, 2);
});

test('prompt lookup requires an agent in the requested session', () => {
  const members = [{ herdr_id: 't1' }];
  assert.equal(requireSessionAgent(members, 't1'), members[0]);
  assert.throws(() => requireSessionAgent(members, 't2'), { statusCode: 404 });
});
