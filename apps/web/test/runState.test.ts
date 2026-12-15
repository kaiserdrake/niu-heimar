import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStatuses, endRun, mergeFetchedAgents, startRun } from '../src/lib/runState.js';
import { sessionDot } from '../src/lib/sessionDot.js';
import type { AgentNode } from '../src/types.js';

const node = (id: string, status: AgentNode['status']) => ({ id, status }) as AgentNode;

test('a finished worker ends neither the lead run nor another worker run', () => {
  let runs = startRun({}, 's', 't1', 'run-1', 1);
  runs = startRun(runs, 's', 't1', 'sub:t2', 2);
  runs = startRun(runs, 's', 't1', 'sub:t3', 3);
  runs = endRun(runs, 's', 't1', 'sub:t2');
  assert.deepEqual(Object.keys(runs), ['s:t1', 's:sub:t3']);
  assert.equal(endRun(runs, 's', 't1', 'older-run'), runs);
  assert.deepEqual(endRun(endRun(runs, 's', 't1', 'sub:t3'), 's', 't1', 'run-1'), {});
});

test('the hub snapshot repairs a status the browser still shows as working', () => {
  const agents = [node('s:t1', 'idle'), node('s:t2', 'working')];
  assert.deepEqual(applyStatuses(agents, { 's:t2': 'idle' }).map((a) => a.status), ['idle', 'idle']);
  assert.equal(applyStatuses(agents, { 's:t2': 'working', 'other:t9': 'idle' }), agents);
});

test('an agent list requested before the snapshot does not bring the old status back', () => {
  const fetched = [node('s:t2', 'working')];
  const statuses = { 's:t2': 'idle' } as const;
  assert.equal(mergeFetchedAgents(fetched, 100, { at: 150, statuses })[0].status, 'idle');
  assert.equal(mergeFetchedAgents(fetched, 200, { at: 150, statuses })[0].status, 'working');
});

test('a background session shows as working from the hub snapshot alone', () => {
  const idle = { error: false, blocked: false, running: false, recentDone: false };
  assert.deepEqual(sessionDot({ working: true }, idle), { color: 'blue', label: 'Working', pulse: true });
  assert.equal(sessionDot(undefined, idle).color, null);
});
