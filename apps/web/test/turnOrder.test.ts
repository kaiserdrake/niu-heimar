import assert from 'node:assert/strict';
import test from 'node:test';
import { workerCardsByLeadRun } from '../src/lib/turnOrder';

test('worker cards move into the last lead run of their own turn', () => {
  const byRun = workerCardsByLeadRun([
    { id: 'p1', kind: 'prompt' },
    { id: 'lead1', kind: 'run' },
    { id: 'w1', kind: 'run', workerHerdrId: 't1' },
    { id: 'r1', kind: 'hc-report' },
    { id: 'a1', kind: 'approval' },
    { id: 'p2', kind: 'prompt' },
    { id: 'w2', kind: 'run', workerHerdrId: 't2' },
    { id: 'lead2', kind: 'run' },
  ]);
  assert.deepEqual([...byRun], [['lead1', [2, 3]]]);
});
