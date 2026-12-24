import assert from 'node:assert/strict';
import test from 'node:test';
import { latestLeadRun, sessionAttention, statusDrifted, waitingFor, workerRunStatus } from '../src/sessionWaiting.js';

const lead = { session_id: 'background', herdr_id: 't2', role: 'orchestrator', parent_agent_id: null, hc_state: 'live', status: 'idle' };
const worker = { ...lead, herdr_id: 't3', name: 'Reviewer', role: 'worker', parent_agent_id: 'lead', status: 'working' };
const run = { kind: 'run', pendingTasks: ['build', 'lint'] };
const runs = new Map([['background:t2', run]]);

test('latest lead turn skips worker runs and stops at a newer prompt', () => {
  assert.equal(latestLeadRun([run, { kind: 'run', workerHerdrId: 't3' }]), run);
  assert.equal(latestLeadRun([run, { kind: 'prompt' }]), undefined);
  assert.equal(waitingFor([{ ...worker, status: 'blocked' }], run), 'Reviewer');
});

test('fresh snapshot includes both kinds of background waits without client history and clears each', () => {
  const selected = { ...lead, session_id: 'selected', herdr_id: 't1' };
  const agents = [selected, lead, worker];
  assert.deepEqual(sessionAttention(agents, runs), { background: { waiting: 'Reviewer' } });
  assert.deepEqual(sessionAttention(agents, new Map()), { background: { waiting: 'Reviewer' } });
  const idle = [selected, lead, { ...worker, status: 'done' }];
  assert.deepEqual(sessionAttention(idle, runs), { background: { waiting: 'build, lint' } });
  assert.deepEqual(sessionAttention(idle, new Map()), {});
});

test('dead and parked leads cannot wait, dead workers cannot keep a wait alive', () => {
  for (const change of [{ hc_state: 'missing' }, { hc_state: 'finished' }, { role: 'orchestrator-parked' }]) {
    assert.deepEqual(sessionAttention([{ ...lead, ...change }, worker], runs), {});
  }
  assert.deepEqual(sessionAttention([lead, { ...worker, hc_state: 'missing' }], new Map()), {});
});

test('errors and input requests take priority over waiting', () => {
  const blocked = { ...worker, status: 'blocked' };
  assert.deepEqual(sessionAttention([lead, blocked], runs), { background: { blocked: true } });
  assert.deepEqual(sessionAttention([{ ...lead, status: 'error' }, blocked], runs), { background: { error: true } });
});

test('a lead whose terminal reports working while it waits for a worker still marks the session', () => {
  assert.deepEqual(sessionAttention([{ ...lead, status: 'working' }, worker], new Map()), { background: { waiting: 'Reviewer' } });
});

test('a working lead with nothing to wait for marks its session without any run event', () => {
  const working = { ...lead, status: 'working' };
  assert.deepEqual(sessionAttention([working, { ...worker, status: 'idle' }], new Map()), { background: { working: true } });
  assert.deepEqual(sessionAttention([lead, { ...worker, status: 'idle' }], new Map()), {});
});

test('a recorded status is repaired only when the terminal reports a really different one', () => {
  assert.equal(statusDrifted('working', 'idle', true), true);
  assert.equal(statusDrifted('idle', 'working', true), true);
  assert.equal(statusDrifted('done', 'idle', true), false);
  assert.equal(statusDrifted('working', 'working', true), false);
  // opencode reports no status: "idle" is only the default there.
  assert.equal(statusDrifted('working', 'idle', false), false);
});

test('a worker card whose done event was lost follows the worker', () => {
  const card = { status: 'running', startedAt: 0 };
  assert.equal(workerRunStatus(card, { status: 'working' }, 60_000), 'running');
  assert.equal(workerRunStatus(card, { status: 'blocked' }, 60_000), 'running');
  assert.equal(workerRunStatus(card, { status: 'idle' }, 60_000), 'done');
  assert.equal(workerRunStatus(card, { status: 'error' }, 60_000), 'error');
  assert.equal(workerRunStatus(card, undefined, 60_000), 'done');
  assert.equal(workerRunStatus(card, { status: 'idle' }, 5_000), 'running');
  assert.equal(workerRunStatus({ status: 'error', startedAt: 0 }, { status: 'working' }, 60_000), 'error');
});

test('a lead whose terminal came back as a shell is reported, unless another lead runs', () => {
  const lost = { ...lead, hc_state: 'lost', status: 'done' };
  assert.deepEqual(sessionAttention([lost], new Map()), { background: { terminated: true } });
  assert.deepEqual(sessionAttention([lost, { ...lead, herdr_id: 't9' }], new Map()), {});
  assert.deepEqual(sessionAttention([{ ...lost, hc_state: 'missing' }], new Map()), {});
});
