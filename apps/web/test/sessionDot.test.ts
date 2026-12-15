import assert from 'node:assert/strict';
import test from 'node:test';
import { isUnackedError } from '../../hub/src/sessionWaiting.js';
import { agentDot, sessionDot } from '../src/lib/sessionDot.js';

test('background card pulses for either wait without selected agents or active runs', () => {
  const idle = { error: false, blocked: false, running: false, recentDone: false };
  for (const waiting of ['Reviewer', 'build, lint']) {
    assert.deepEqual(sessionDot({ waiting }, idle), { color: 'blue', label: `Waiting for ${waiting}...`, pulse: true });
    assert.equal(sessionDot({ waiting }, { ...idle, blocked: true }).color, 'yellow');
    assert.equal(sessionDot({ waiting }, { ...idle, blocked: true, error: true }).color, 'red');
  }
  assert.equal(sessionDot(undefined, idle).color, null);
});

test('agent dots share session signals and only idle leads take a waiting reason', () => {
  for (const [status, color, pulse] of [
    ['idle', 'gray', false],
    ['working', 'blue', true],
    ['blocked', 'yellow', true],
    ['error', 'red', false],
    ['done', 'green', false],
  ] as const) {
    const dot = agentDot(status);
    assert.deepEqual([dot.color, dot.pulse], [color, pulse]);
    if (status !== 'idle') assert.deepEqual(agentDot(status, 'lint'), dot);
  }
  assert.deepEqual(agentDot('idle', 'lint'), { color: 'blue', pulse: true, label: 'Waiting for lint...' });
});

test('known errors keep the agent dot red without escalating to the session', () => {
  const known = { status: 'error', error_acked_at: '2026-12-15' } as const;
  assert.equal(agentDot(known.status).color, 'red');
  assert.equal(isUnackedError(known), false);
  assert.equal(isUnackedError({ status: 'idle' }), false);
  assert.equal([known, { status: 'error' }].filter(isUnackedError).length, 1);
});
