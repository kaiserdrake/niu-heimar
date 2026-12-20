import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { HcRpc, HcRpcError } from '../src/hcRpc.js';
import {
  close, move, presetToTree, resize, split, validate, validateDocument,
  type PtyDocument, type PtySplit,
} from '../src/ptyLayout.js';

function fixture(answer: (method: string) => string | undefined, timeout = 1000) {
  const requests: unknown[] = [];
  let closed = 0;
  const rpc = new HcRpc(() => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.once('data', chunk => {
      const { jsonrpc, id, method, params } = JSON.parse(chunk.toString());
      requests.push([jsonrpc, id, method, params]);
      const response = answer(method);
      if (response === undefined) return;
      stdout.write(response.slice(0, 5));
      stdout.end(response.slice(5) + '\n');
    });
    return Object.assign(new EventEmitter(), {
      stdin, stdout, stderr: new PassThrough(), kill() { closed++; return true; },
    }) as unknown as ChildProcessWithoutNullStreams;
  }, timeout);
  return { rpc, requests, closed: () => closed };
}

test('plain hc calls match the wire schema without shell environment overrides', async () => {
  const hello = { generation: 1, framed: false, version: '0.1.23', core: { id: 'x', name: 'local' },
    features: [], methods: [] };
  const terminal = { address: 't42', labels: {}, argv: [], cwd: '/', state: 'live',
    created_ms: 1, screen: '', cols: 80, rows: 24 };
  const results: Record<string, unknown> = {
    hello, 'terminal.run': terminal, 'terminal.label': terminal,
    'doc.get': { value: null, version: 0 }, 'doc.set': { version: 1 },
  };
  const f = fixture(method => JSON.stringify({ jsonrpc: '2.0', id: 1, result: results[method] }));
  const options = { name: 'dev.1', cwd: '/', size: { cols: 80, rows: 24 },
    labels: { 'niu.pty': 'pty-a', where: 'dev / server' } };
  const value = { v: 1, sessions: [] };
  assert.deepEqual(await f.rpc.hello(), hello);
  assert.deepEqual(await f.rpc.terminalRun(options), terminal);
  assert.deepEqual(await f.rpc.terminalLabel('t42', { where: '' }), terminal);
  assert.deepEqual(await f.rpc.docGet('niu.pty'), results['doc.get']);
  assert.deepEqual(await f.rpc.docSet('niu.pty', value, 0), { version: 1 });
  assert.deepEqual(f.requests, [
    ['2.0', 1, 'hello', { generation: 1, framed: false }],
    ['2.0', 1, 'terminal.run', { ...options, keep: true, no_parent: true, no_notify: true }],
    ['2.0', 1, 'terminal.label', { terminal: 't42', labels: { where: '' } }],
    ['2.0', 1, 'doc.get', { name: 'niu.pty' }],
    ['2.0', 1, 'doc.set', { name: 'niu.pty', value, version: 0 }],
  ]);
  assert.equal(f.closed(), 5);
});

test('terminal.list uses all=true and rejects compact hc ls rows and incomplete ancestry', async () => {
  // hc 0.1.23 emits where, but no labels or argv, in the CLI summary.
  const summary = { address: 't1', agent: 'zsh', cwd: '/tmp', name: 'dev.1', state: 'live', turn: 0, where: 'dev / Shell' };
  const terminal = { address: 't1', argv: ['/usr/bin/zsh'], cwd: '/tmp', name: 'dev.1', state: 'live',
    parent: null, pid: 42, labels: { 'niu.pty': 'pty-a', where: summary.where } };
  const snapshot = { machines: [], hidden_finished: 0, terminals: [terminal] };
  const reply = (result: object) => fixture(() => JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  const f = reply(snapshot);
  assert.deepEqual(await f.rpc.terminalList(), [terminal]);
  assert.deepEqual(f.requests, [['2.0', 1, 'terminal.list', { all: true }]]);
  for (const result of [{ hidden_finished: 0, terminals: [summary] }, { ...snapshot, hidden_finished: 1 },
    { ...snapshot, terminals: [{ ...terminal, parent: undefined }] }]) {
    await assert.rejects(reply(result).rpc.terminalList(), /Incomplete hc terminal snapshot/);
  }
});

test('conflicts preserve data.kind and do not retry writes', async () => {
  const f = fixture(() => JSON.stringify({ jsonrpc: '2.0', id: 1,
    error: { message: 'stale', code: -32000, data: { kind: 'conflict', hint: 'read again' } } }));
  await assert.rejects(f.rpc.docSet('niu.pty', {}, 2), e =>
    e instanceof HcRpcError && e.kind === 'conflict' && e.code === -32000 && e.hint === 'read again');
  assert.equal(f.requests.length, 1);
  assert.equal(f.closed(), 1);
});

test('bad replies, EOF and stalled bridges fail and release the connection', async () => {
  for (const line of ['bad', '{"jsonrpc":"2.0","id":2,"result":{}}',
    '{"jsonrpc":"2.0","id":1,"result":{"version":0}}', '{"jsonrpc":"2.0","method":"event"}', undefined]) {
    const f = fixture(() => line, 20);
    await assert.rejects(f.rpc.docGet('niu.pty'));
    assert.equal(f.closed(), 1);
  }
});

const a = { terminal: 't42', title: 'npm' };
const b = { terminal: 't43' };
const c = { terminal: 't47' };
const row: PtySplit = { type: 'row', children: [a, b, c] };
const stack: PtySplit = { type: 'row', children: [
  { ...a, weight: 57 }, { type: 'column', weight: 43, children: [b, c] },
] };

test('presets preserve order, titles and membership, single preserves exact tree', () => {
  assert.equal(presetToTree('single', stack), stack);
  assert.deepEqual(presetToTree('lead-stack', row), stack);
  assert.deepEqual(presetToTree('split-h', stack), row);
  assert.deepEqual(presetToTree('split-v', stack), { ...row, type: 'column' });
  assert.deepEqual(presetToTree('grid-2x2', stack), {
    type: 'column', children: [{ type: 'row', children: [a, b] }, c],
  });
  for (const preset of ['single', 'split-h', 'split-v', 'lead-stack', 'grid-2x2'] as const) {
    assert.equal(presetToTree(preset, a), a);
    assert.ok(validate(presetToTree(preset, stack), ['t42', 't43', 't47']));
  }
});

test('split and collapse preserve parent weights and never mutate inputs', () => {
  const original = structuredClone(stack);
  const tree = split(stack, 't42', { terminal: 't9' }, 'column');
  assert.deepEqual(close(tree, 't9'), stack);
  const resized = resize(stack, [1], [2, 3]);
  assert.deepEqual(close(resized, 't43'), {
    type: 'row', children: [{ ...a, weight: 57 }, { ...c, weight: 43 }],
  });
  assert.deepEqual(close(stack, 't42'), { type: 'column', children: [b, c] });
  assert.equal(close(a, 't42'), null);
  assert.deepEqual(stack, original);
  assert.throws(() => split(stack, 't42', b, 'row'));
  assert.throws(() => split(stack, 'missing', { terminal: 't9' }, 'row'));
  assert.throws(() => resize(stack, [0], [1, 2]));
  for (const weights of [[1], [0, 1], [1, Infinity], [NaN, 1]]) {
    assert.throws(() => resize(stack, [], weights));
  }
});

test('moves retain titles within and between tabs and allow the source to empty', () => {
  assert.deepEqual(move(a, 't42', b), { source: null, destination: { type: 'row', children: [b, a] } });
  assert.deepEqual(move(stack, 't42', null).destination, a);
  const moved = move(row, 't42', row, 't47', 'column');
  assert.equal(moved.source, moved.destination);
  assert.deepEqual(moved.destination, { type: 'row', children: [b, { type: 'column', children: [c, a] }] });
  assert.throws(() => move(row, 'missing', null));
});

test('validate tree shape, membership and document-wide uniqueness', () => {
  const tab = { id: 'tab-a', name: 'server', preset: 'custom', root: stack } as const;
  const session = { id: 'pty-a', name: 'dev', cwd: '/', slug: 'dev',
    preset: 'lead-stack', tabs: [tab] } satisfies PtyDocument['sessions'][number];
  assert.ok(validateDocument({ v: 1, sessions: [session] }));
  assert.ok(validateDocument({ v: 1, sessions: [] }));
  assert.ok(validateDocument({ v: 1, sessions: [{ ...session, domain: 'WORK' }] }));
  for (const change of [{ tabs: [] }, { tabs: [tab, { ...tab, id: 'tab-b' }] }]) {
    assert.equal(validateDocument({ v: 1, sessions: [{ ...session, ...change }] }), false);
  }
  assert.equal(validate(row, ['t42', 't43', 't9']), false);
  for (const bad of [null, { ...row, terminal: 't9' }, { ...row, children: [a] },
    { ...row, children: [a, a] }, { ...a, weight: -1 }, { ...row, type: 'grid' }]) {
    assert.equal(validate(bad), false);
  }
});

test('document capability check requires both methods and caches successful hello', async () => {
  for (const methods of [['doc.get'], ['doc.set'], ['doc.get', 'doc.set']]) {
    const f = fixture(() => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { generation: 1, framed: false, methods } }));
    if (methods.length === 1) await assert.rejects(f.rpc.checkDocuments(), /Update herdr-core: `hc update`/);
    else {
      await f.rpc.checkDocuments();
      await f.rpc.checkDocuments();
    }
    assert.deepEqual(f.requests.map(r => (r as string[])[2]), ['hello']);
  }
});
