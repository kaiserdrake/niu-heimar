/** Each terminal's agent is tied to its own transcript by process id, never by "newest in the folder". */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { HcTerminalInfo } from '../src/herdr.js';
import { TranscriptResolver, encodeClaudeProjectDir } from '../src/transcriptResolver.js';

const CWD = '/repo/shared';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-resolver-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const proc = path.join(tmp, 'proc');
  const projects = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(CWD));
  const agyRoot = path.join(home, '.gemini', 'antigravity-cli');
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(agyRoot, 'log'), { recursive: true });
  const terms = new Map<string, HcTerminalInfo>();

  const w = {
    tmp,
    home,
    proc,
    terms,
    /** A live process in the fake /proc. */
    process(pid: number, start = `${pid}00`, children: number[] = []) {
      const dir = path.join(proc, String(pid));
      fs.mkdirSync(path.join(dir, 'fd'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'task', String(pid)), { recursive: true });
      const fields = Array.from({ length: 40 }, () => '0');
      fields[0] = 'S';
      fields[19] = start;
      fs.writeFileSync(path.join(dir, 'stat'), `${pid} (a (b) c) ${fields.join(' ')}\n`);
      fs.writeFileSync(path.join(dir, 'task', String(pid), 'children'), children.join(' '));
    },
    kill(pid: number) {
      fs.rmSync(path.join(proc, String(pid)), { recursive: true, force: true });
    },
    claude(pid: number, sessionId: string, opts: { write?: boolean; procStart?: string } = {}) {
      fs.writeFileSync(
        path.join(home, '.claude', 'sessions', `${pid}.json`),
        JSON.stringify({ pid, sessionId, cwd: CWD, procStart: opts.procStart ?? `${pid}00` })
      );
      const file = path.join(projects, `${sessionId}.jsonl`);
      if (opts.write !== false) fs.writeFileSync(file, '{"type":"user"}\n');
      return file;
    },
    /** Antigravity holds presence/<id>.lock open; fd 1 is its log. */
    agy(pid: number, ids: string[], log = '') {
      const fd = path.join(proc, String(pid), 'fd');
      const logFile = path.join(agyRoot, 'log', `cli-${pid}.log`);
      fs.writeFileSync(logFile, log);
      fs.symlinkSync(logFile, path.join(fd, '1'));
      ids.forEach((id, i) => fs.symlinkSync(path.join(agyRoot, 'presence', `${id}.lock`), path.join(fd, String(20 + i))));
      return ids.map((id) => {
        const file = path.join(agyRoot, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '{}\n');
        return file;
      });
    },
    terminal(address: string, pid: number, foreground = pid, state = 'live') {
      terms.set(address, {
        address,
        labels: {},
        argv: [],
        cwd: CWD,
        state,
        pid,
        foreground: { pid: foreground },
      });
    },
    resolver(stateFile?: string) {
      return new TranscriptResolver({
        homeDir: home,
        procDir: proc,
        stateFile,
        ttlMs: 0,
        getTerminal: async (a) => terms.get(a) ?? null,
      });
    },
  };
  return w;
}

test('two claude terminals in one folder resolve to their own transcripts', async (t) => {
  const w = world(t);
  w.process(101);
  w.process(202);
  const mine = w.claude(101, uuid(1));
  const theirs = w.claude(202, uuid(2));
  // The other agent's transcript is the newest one in the folder.
  fs.utimesSync(theirs, new Date(), new Date(Date.now() + 60_000));
  w.terminal('tA', 101);
  w.terminal('tB', 202);
  const r = w.resolver();
  assert.equal((await r.resolve('tA', 'claude'))?.file, mine);
  assert.equal((await r.resolve('tB', 'claude'))?.file, theirs);
  assert.notEqual(mine, theirs);
});

test('nothing is shown when the terminal cannot be tied to a transcript', async (t) => {
  const w = world(t);
  w.process(101);
  w.process(202);
  w.claude(202, uuid(2));
  w.terminal('shell', 101); // a plain shell in the same folder
  const r = w.resolver();
  assert.equal(await r.resolve('shell', 'claude'), null);
  assert.equal(await r.resolve('missing', 'claude'), null);
  assert.equal(await r.resolve('shell'), null);
});

test('a claude started from a shell is found through the process tree', async (t) => {
  const w = world(t);
  w.process(300, undefined, [301]);
  w.process(301, undefined, [302]);
  w.process(302);
  const file = w.claude(302, uuid(3));
  w.terminal('t', 300, 300);
  assert.equal((await w.resolver().resolve('t', 'claude'))?.file, file);
});

test('/clear and resume follow the new session id; a fresh one shows nothing until written', async (t) => {
  const w = world(t);
  w.process(101);
  w.claude(101, uuid(1));
  w.terminal('t', 101);
  const r = w.resolver();
  assert.equal((await r.resolve('t', 'claude'))?.file.endsWith(`${uuid(1)}.jsonl`), true);
  const next = w.claude(101, uuid(9), { write: false });
  assert.equal(await r.resolve('t', 'claude'), null, 'never the pre-/clear conversation');
  fs.writeFileSync(next, '{}\n');
  assert.equal((await r.resolve('t', 'claude'))?.file, next);
});

test('an exited agent keeps its last transcript, across hub restarts too', async (t) => {
  const w = world(t);
  const stateFile = path.join(w.tmp, 'state', 'transcript-owners.json');
  w.process(101);
  const file = w.claude(101, uuid(1));
  w.terminal('t', 101);
  assert.deepEqual(await w.resolver(stateFile).resolve('t', 'claude'), { file, kind: 'claude', live: true });

  w.kill(101);
  fs.rmSync(path.join(w.home, '.claude', 'sessions', '101.json'));
  w.terminal('t', 101, 101, 'finished');
  assert.deepEqual(await w.resolver(stateFile).resolve('t', 'claude'), { file, kind: 'claude', live: false });
  assert.equal(await w.resolver(stateFile).resolve('t', 'gemini-neon'), null);
});

test('a session file left by a dead process whose pid was reused is ignored', async (t) => {
  const w = world(t);
  w.process(101, '555');
  w.claude(101, uuid(1), { procStart: '444' });
  w.terminal('t', 101);
  assert.equal(await w.resolver().resolve('t', 'claude'), null);
});

test('antigravity terminals resolve through the conversation lock they hold', async (t) => {
  const w = world(t);
  w.process(401);
  w.process(402);
  const [a] = w.agy(401, [uuid(41)]);
  const [b] = w.agy(402, [uuid(42)]);
  w.terminal('ga', 401);
  w.terminal('gb', 402);
  const r = w.resolver();
  assert.deepEqual(await r.resolve('ga', 'gemini-neon'), { file: a, kind: 'agy', live: true });
  assert.equal((await r.resolve('gb'))?.file, b);
  assert.equal(await r.resolve('ga', 'claude'), null);
});

test('with several open conversations the one its log names last wins, else none', async (t) => {
  const w = world(t);
  w.process(401);
  const [, second] = w.agy(401, [uuid(41), uuid(42)], `Streaming conversation ${uuid(41)}\nStreaming conversation ${uuid(42)}\n`);
  w.terminal('g', 401);
  assert.equal((await w.resolver().resolve('g', 'gemini-neon'))?.file, second);

  w.process(402);
  w.agy(402, [uuid(43), uuid(44)], 'nothing useful');
  w.terminal('h', 402);
  assert.equal(await w.resolver().resolve('h', 'gemini-neon'), null);
});
