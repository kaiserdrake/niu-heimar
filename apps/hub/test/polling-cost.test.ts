import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { WebSocket } from 'ws';
import { EventClients, type EventSocket } from '../src/eventClients.js';
import { HcRpc } from '../src/hcRpc.js';
import { HerdrCoreBridge, type HcTerminalInfo } from '../src/herdr.js';
import { TranscriptCache, type TranscriptImages } from '../src/transcriptTailer.js';
import { sessionTranscripts, TranscriptLinker } from '../src/vault/transcriptLinks.js';

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polling-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const record = (type: 'user' | 'assistant', content: unknown, extra: object = {}) =>
  `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content, ...extra } })}\n`;

const noImages = (scope = 's1'): TranscriptImages => ({ scope, save: () => 'unavailable', has: () => false });
const texts = (read: { blocks: Array<{ text?: string }> }) => read.blocks.map((b) => b.text);

test('an unchanged transcript is parsed once and a changed one again', (t) => {
  const file = path.join(tempDir(t), 'a.jsonl');
  fs.writeFileSync(file, record('user', 'first'));
  const cache = new TranscriptCache();
  const read = () => cache.read('claude', file, 24, noImages());

  const one = read();
  const reads = t.mock.method(fs, 'readFileSync');
  assert.equal(read().blocks[0], one.blocks[0]);
  assert.equal(reads.mock.callCount(), 0);
  // Another owner does not get this one's entry.
  assert.notEqual(cache.read('claude', file, 24, noImages('s2')).blocks[0], one.blocks[0]);
  assert.equal(reads.mock.callCount(), 1);

  fs.appendFileSync(file, record('assistant', [{ type: 'text', text: 'reply' }]));
  assert.deepEqual(texts(read()), ['first', 'reply']);

  // Truncated, then replaced by a file of the same size and time.
  fs.writeFileSync(file, record('user', 'again'));
  assert.equal(read().blocks[0].text, 'again');
  const before = fs.statSync(file);
  const next = `${file}.next`;
  fs.writeFileSync(next, fs.readFileSync(file, 'utf8').replace('again', 'other'));
  fs.utimesSync(next, before.atime, before.mtime);
  fs.renameSync(next, file);
  assert.equal(read().blocks[0].text, 'other');

  fs.rmSync(file);
  assert.deepEqual(read(), { filePath: file, mtimeMs: 0, blocks: [] });
});

test('a quiet run is closed although its file did not change', (t) => {
  const file = path.join(tempDir(t), 'a.jsonl');
  fs.writeFileSync(file, record('user', 'go') + record('assistant', [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]));
  const cache = new TranscriptCache();
  const read = () => cache.read('claude', file, 24, noImages()).blocks;

  const running = read().at(-1)!;
  assert.equal(running.status, 'running');
  const later = Date.now() + 11 * 60_000;
  const clock = t.mock.method(Date, 'now', () => later);
  const closed = read().at(-1)!;
  assert.equal(closed.status, 'done');
  assert.equal(closed.activities![0].status, 'done');
  // The cached blocks are not changed by closing the run.
  clock.mock.restore();
  assert.equal(running.status, 'running');
  assert.equal(running.activities![0].status, 'running');
  assert.equal(read().at(-1)!.status, 'running');
});

test('closing a quiet empty run keeps the asked number of blocks', (t) => {
  const file = path.join(tempDir(t), 'a.jsonl');
  fs.writeFileSync(file, record('user', 'one') + record('user', 'two'));
  const cache = new TranscriptCache();
  const read = () => cache.read('claude', file, 2, noImages()).blocks.map((b) => b.kind);
  assert.deepEqual(read(), ['prompt', 'run']);
  const later = Date.now() + 11 * 60_000;
  t.mock.method(Date, 'now', () => later);
  assert.deepEqual(read(), ['prompt', 'prompt']);
});

test('images dropped from the store are saved again', (t) => {
  const file = path.join(tempDir(t), 'a.jsonl');
  fs.writeFileSync(file, record('user', 'see data:image/png;base64,aGVsbG8='));
  const stored = new Set<string>();
  let saves = 0;
  const images: TranscriptImages = {
    scope: 's1',
    save: () => { saves += 1; stored.add('embedded:one'); return 'embedded:one'; },
    has: (ref) => stored.has(ref),
  };
  const cache = new TranscriptCache();
  cache.read('claude', file, 24, images);
  cache.read('claude', file, 24, images);
  assert.equal(saves, 1);
  stored.clear();
  cache.read('claude', file, 24, images);
  assert.equal(saves, 2);
  assert.ok(stored.has('embedded:one'));
});

test('the transcript cache is bounded', (t) => {
  const dir = tempDir(t);
  const files = ['a', 'b'].map((name) => path.join(dir, `${name}.jsonl`));
  for (const file of files) fs.writeFileSync(file, record('user', file));
  for (const cache of [new TranscriptCache(1), new TranscriptCache(8, 10)]) {
    const first = cache.read('claude', files[0], 24, noImages()).blocks[0];
    cache.read('claude', files[1], 24, noImages());
    assert.notEqual(cache.read('claude', files[0], 24, noImages()).blocks[0], first);
  }
});

const terminal = (address: string, session: string, extra: Partial<HcTerminalInfo> = {}): HcTerminalInfo =>
  ({ address, labels: { session }, argv: ['claude'], cwd: '/', state: 'live', ...extra });

test('views share a running terminal listing, later calls list again', async () => {
  const bridge = new HerdrCoreBridge('/bin/false');
  let calls = 0;
  let release!: (terms: HcTerminalInfo[]) => void;
  bridge.listTerminals = () => {
    calls += 1;
    return new Promise((resolve) => { release = resolve; });
  };
  const both = [bridge.sharedTerminals(true), bridge.sharedTerminals(true, true)];
  assert.equal(calls, 1);
  release([terminal('t1', 's1')]);
  const [a, b] = await Promise.all(both);
  assert.equal(a, b);

  const later = bridge.sharedTerminals(true);
  assert.equal(calls, 2);
  // Removing a terminal ends the sharing: the listing under way may still show it.
  const releaseLater = release;
  await bridge.removeTerminal('t1');
  const after = bridge.sharedTerminals(true);
  assert.equal(calls, 3);
  release([]);
  releaseLater([terminal('t1', 's1')]);
  assert.deepEqual(await after, []);
  await later;

  bridge.listTerminals = async () => { throw new Error('down'); };
  assert.deepEqual(await bridge.sharedTerminals(false), []);
  await assert.rejects(bridge.sharedTerminals(false, true), /down/);
});

test('views share a running labelled listing', async () => {
  const rpc = new HcRpc();
  let calls = 0;
  rpc.terminalList = async () => { calls += 1; return []; };
  await Promise.all([rpc.sharedTerminalList(), rpc.sharedTerminalList()]);
  assert.equal(calls, 1);
  await rpc.sharedTerminalList();
  assert.equal(calls, 2);
});

test('one listing finds the transcripts of every session', async () => {
  const listed = [
    terminal('t1', 's1'),
    terminal('t2', 's1', { state: 'finished' }),
    terminal('t3', 's2'),
    // Recorded for s1, but the address now belongs to another session.
    terminal('t4', 'other'),
  ];
  const asked: Array<[string, string, boolean]> = [];
  const resolver = {
    resolve: async (address: string, _?: unknown, owner?: { sessionId: string }, term?: HcTerminalInfo) => {
      asked.push([owner!.sessionId, address, Boolean(term)]);
      return { file: `${address}.jsonl`, kind: 'claude' as const, live: true };
    },
  };
  const sessions = [
    { id: 's1', domain: 'WORK', recorded: ['t1', 't4', 'gone', 'box/t9'] },
    { id: 's2', domain: 'PERSONAL', recorded: [] },
  ];
  let lists = 0;
  const found = await sessionTranscripts(sessions, async () => { lists += 1; return listed; }, resolver);
  assert.equal(lists, 1);
  assert.deepEqual(found.get('s1'), ['t1.jsonl', 'box/t9.jsonl', 't2.jsonl']);
  assert.deepEqual(found.get('s2'), ['t3.jsonl']);
  assert.deepEqual(asked, [['s1', 't1', true], ['s1', 'box/t9', false], ['s1', 't2', true], ['s2', 't3', true]]);

  // Without a listing every recorded terminal is looked up.
  asked.length = 0;
  await sessionTranscripts(sessions, async () => { throw new Error('down'); }, resolver);
  assert.deepEqual(asked.map(([, address, listedTerm]) => [address, listedTerm]),
    [['t1', false], ['t4', false], ['gone', false], ['box/t9', false]]);
});

test('the brief of an unowned transcript is read again only after it changes', (t) => {
  const home = tempDir(t);
  const cwd = path.join(home, 'work');
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, 'no brief yet\n');
  const vault = { store: { relFromAbsolute: () => null }, recordAgentWrite: () => true };
  const linker = new TranscriptLinker(vault as never, home);
  const session = { id: 's1', cwd, startedAt: 0, transcripts: [], usesVault: false };
  const opens = t.mock.method(fs, 'openSync');
  const headReads = () => opens.mock.calls.filter((c) => c.arguments[0] === file).length;

  linker.scan([session]);
  linker.scan([session]);
  assert.equal(headReads(), 1);
  fs.appendFileSync(file, '/api/sessions/s2/\n');
  linker.scan([session]);
  assert.equal(headReads(), 2);
  // A session not asked about before needs the head again.
  linker.scan([session, { ...session, id: 's2' }]);
  linker.scan([session, { ...session, id: 's2' }]);
  assert.equal(headReads(), 3);
});

function fakeSocket(): EventSocket & { sent: string[]; terminated: boolean } {
  return {
    readyState: 1, bufferedAmount: 0, sent: [], terminated: false,
    send(data) { this.sent.push(data); },
    terminate() { this.terminated = true; },
  };
}

test('snapshots go to a joining client only, until something changes', () => {
  const clients = new EventClients();
  const old = fakeSocket();
  clients.add(old);
  clients.joined(clients.joiners());
  const fresh = fakeSocket();
  clients.add(fresh);
  const joiners = clients.joiners();
  clients.snapshot('same', false, joiners);
  clients.snapshot('new', true, joiners);
  clients.joined(joiners);
  clients.snapshot('same', false, clients.joiners());
  assert.deepEqual(old.sent, ['new']);
  assert.deepEqual(fresh.sent, ['same', 'new']);
});

test('a client over the queue bound is dropped, a first snapshot does not count', () => {
  const dropped: number[] = [];
  const clients = new EventClients((queued) => dropped.push(queued), 100);
  const slow = fakeSocket();
  clients.add(slow);
  const joiners = clients.joiners();
  clients.snapshot('x'.repeat(250), false, joiners);
  slow.bufferedAmount = 250;
  clients.broadcast('event');
  assert.equal(slow.terminated, false);
  slow.bufferedAmount = 400;
  clients.broadcast('lost');
  assert.equal(slow.terminated, true);
  assert.equal(clients.size, 0);
  assert.equal(clients.joiners().size, 0);
  assert.deepEqual(dropped, [400]);
  assert.equal(slow.sent.includes('lost'), false);
});

test('a socket that stops reading is closed and can join again', async (t) => {
  const clients = new EventClients(() => {}, 256 * 1024);
  const app = Fastify();
  await app.register(websocket);
  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}/ws`;
  const open = async () => {
    const socket = new WebSocket(url);
    await new Promise((resolve) => socket.once('open', resolve));
    while (clients.size === 0) await new Promise((resolve) => setImmediate(resolve));
    return socket;
  };

  const slow = await open();
  slow.pause();
  const big = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < 64 && clients.size; i++) {
    clients.broadcast(big);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(clients.size, 0);
  const closed = new Promise((resolve) => slow.once('close', resolve));
  slow.on('error', () => {});
  slow.resume();
  await closed;

  const again = await open();
  assert.equal(clients.joiners().size, 1);
  again.close();
});
