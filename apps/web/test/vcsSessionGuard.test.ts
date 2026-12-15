import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readScoped, SessionRequestGuard } from '../src/lib/vcsSessionGuard';

test('readScoped immediately hides previous session overview on session switch', () => {
  const overviewA = { sessionId: 'sess-a', value: { stagedFiles: [{ status: 'M', path: 'a.ts' }] } };
  assert.deepEqual(readScoped(overviewA, 'sess-a'), overviewA.value);
  assert.equal(readScoped(overviewA, 'sess-b'), null);
  assert.equal(readScoped(null, 'sess-a'), null);
});

test('SessionRequestGuard drops stale status responses across session switches and overlapping loads', () => {
  const guard = new SessionRequestGuard('sess-a');
  const statusA1 = guard.beginStatus('sess-a');
  assert.equal(guard.isStatusCurrent(statusA1), true);

  // Overlapping load within same session invalidates older response.
  const statusA2 = guard.beginStatus('sess-a');
  assert.equal(guard.isStatusCurrent(statusA1), false);
  assert.equal(guard.isStatusCurrent(statusA2), true);

  // Switching to session B invalidates session A's in-flight load.
  assert.equal(guard.syncSession('sess-b'), true);
  assert.equal(guard.isStatusCurrent(statusA2), false);
  assert.equal(guard.isSessionActive('sess-a'), false);
  assert.equal(guard.isSessionActive('sess-b'), true);

  // Session B's load is current, while session A's late response stays ignored.
  const statusB1 = guard.beginStatus('sess-b');
  assert.equal(guard.isStatusCurrent(statusB1), true);
  assert.equal(guard.isStatusCurrent(statusA2), false);
});

test('SessionRequestGuard drops in-flight operation follow-ups when session switches', () => {
  const guard = new SessionRequestGuard('sess-a');
  const opA = guard.beginOp('sess-a');
  assert.equal(guard.isOpCurrent(opA), true);

  // Switch to session B while opA is still in flight; B starts its own op.
  guard.syncSession('sess-b');
  const opB = guard.beginOp('sess-b');

  // When opA finishes later, it must neither refresh B nor clear B's busy flag.
  assert.equal(guard.isSessionActive(opA.sessionId), false);
  assert.equal(guard.isOpCurrent(opA), false);
  assert.equal(guard.isSessionActive(opB.sessionId), true);
  assert.equal(guard.isOpCurrent(opB), true);
});
