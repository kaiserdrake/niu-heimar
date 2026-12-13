import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { authFilePath, pinError, registerAuthRoutes } from '../src/auth.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-auth-'));
process.env.NIU_STATE_DIR = tmp;
process.env.NIU_VAULT_DIR = path.join(tmp, 'vault');
delete process.env.NIU_IDLE_LOCK_MINUTES;
const repo = fileURLToPath(new URL('../../..', import.meta.url));

const app = Fastify();
registerAuthRoutes(app);
after(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => fs.rmSync(authFilePath(), { force: true }));

const post = async (route: string, payload: object) => {
  const res = await app.inject({ method: 'POST', url: `/api/auth/${route}`, payload });
  return { status: res.statusCode, body: res.json() };
};
const state = async () => (await app.inject({ url: '/api/auth/state' })).json();
const cli = (command: string, input = '') =>
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/pin.mjs', command], {
    cwd: repo,
    input,
    env: process.env,
    encoding: 'utf8',
    stdio: 'pipe',
  });

test('pin rules', () => {
  for (const bad of ['1111', '0000', '1234', '9876', '0123', '123', '12345', 'abcd', 1357, undefined]) {
    assert.ok(pinError(bad), String(bad));
  }
  for (const ok of ['1357', '7890', '1122', '2580']) assert.equal(pinError(ok), null, ok);
});

test('setup, verify, change', async () => {
  assert.deepEqual(await state(), { pinSet: false, lockoutUntil: null, hardLocked: false, idleMinutes: 30 });
  assert.equal((await post('verify', { pin: '1357' })).status, 409);
  assert.equal((await post('setup', { pin: '1234' })).status, 400);
  assert.equal((await post('setup', { pin: '1357' })).status, 201);
  assert.equal((await post('setup', { pin: '2468' })).status, 409);
  assert.equal(fs.statSync(authFilePath()).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(authFilePath(), 'utf8').includes('1357'));
  assert.equal((await post('verify', { pin: '1357' })).status, 200);
  assert.deepEqual(await post('verify', { pin: '9999' }), { status: 401, body: { error: 'Wrong PIN', attemptsLeft: 19 } });
  assert.equal((await post('pin', { currentPin: '1357', newPin: '1111' })).status, 400);
  assert.equal((await post('pin', { currentPin: '0000', newPin: '2580' })).status, 401);
  assert.equal((await post('pin', { currentPin: '1357', newPin: '2580' })).status, 200);
  assert.equal((await post('verify', { pin: '2580' })).status, 200);
});

test('backoff from the 5th failure, hard lock at 20, unlock', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    await post('setup', { pin: '1357' });
    for (let n = 1; n <= 4; n += 1) assert.equal((await post('verify', { pin: '0000' })).status, 401);
    assert.equal((await state()).lockoutUntil, null);
    const waits: number[] = [];
    for (let n = 5; n <= 19; n += 1) {
      assert.equal((await post('verify', { pin: '0000' })).status, 401);
      const until = (await state()).lockoutUntil;
      waits.push((until - Date.now()) / 1000);
      const blocked = await post('verify', { pin: '1357' });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.retryAfter, waits.at(-1));
      mock.timers.setTime(until + 1);
    }
    assert.deepEqual(waits.slice(0, 7), [30, 60, 120, 240, 480, 900, 900]);
    const last = await post('verify', { pin: '0000' });
    assert.equal(last.status, 423);
    assert.equal(last.body.hardLocked, true);
    assert.equal((await post('verify', { pin: '1357' })).status, 423);
    assert.equal((await post('pin', { currentPin: '1357', newPin: '2580' })).status, 423);
    assert.equal((await state()).hardLocked, true);
    assert.match(cli('unlock'), /unlocked/);
    assert.equal((await post('verify', { pin: '1357' })).status, 200);
  } finally {
    mock.timers.reset();
  }
});

test('parallel guesses are each counted', async () => {
  await post('setup', { pin: '1357' });
  await Promise.all(Array.from({ length: 8 }, () => post('verify', { pin: '0000' })));
  assert.equal(JSON.parse(fs.readFileSync(authFilePath(), 'utf8')).failedAttempts, 5);
});

test('CLI set, status, reset apply without a restart', async () => {
  assert.throws(() => cli('set', '1234\n1234\n'));
  assert.throws(() => cli('set', '1357\n2468\n'));
  cli('set', '1357\n1357\n');
  assert.match(cli('status'), /PIN set: +yes/);
  assert.equal((await post('verify', { pin: '1357' })).status, 200);
  cli('reset');
  assert.equal((await state()).pinSet, false);
});

test('idle minutes come from the environment', async () => {
  process.env.NIU_IDLE_LOCK_MINUTES = '5';
  assert.equal((await state()).idleMinutes, 5);
  delete process.env.NIU_IDLE_LOCK_MINUTES;
});
