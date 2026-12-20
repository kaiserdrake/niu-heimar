import assert from 'node:assert/strict';
import test from 'node:test';
import { adoptPtyTerminal, createPtySession, listPtySessions, ptyWsPath, sendPtyCtrlBackslash } from '../src/lib/ptyApi';

test('PTY requests are global and adoption can start a session without a shell creation request', async t => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push([options.method, url, options.body && JSON.parse(String(options.body))]);
    return Response.json({});
  });
  await listPtySessions();
  await adoptPtyTerminal(null, { address: 't1', version: 0 });
  await adoptPtyTerminal('pty-a', { address: 't2', version: 1 });
  await createPtySession({ name: 'Dev' });
  await sendPtyCtrlBackslash('t1');
  assert.deepEqual(calls, [
    ['GET', '/api/pty/sessions', undefined],
    ['POST', '/api/pty/adopt', { address: 't1', version: 0 }],
    ['POST', '/api/pty/sessions/pty-a/adopt', { address: 't2', version: 1 }],
    ['POST', '/api/pty/sessions', { name: 'Dev' }],
    ['POST', '/api/pty/terminals/t1/keys', { keys: 'ctrl+\\' }],
  ]);
  assert.equal(ptyWsPath('t1'), '/ws/pty/t1');
});
