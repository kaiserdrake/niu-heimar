import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byNewestSession } from '../src/lib/sessionOrder';

test('sessions sort newest first, ignoring activity, with a stable tie-break', () => {
  const list = [
    { id: 'old', created_at: '2026-12-01 10:00:00', last_active_at: '2026-12-15 10:00:00' },
    { id: 'a', created_at: '2026-12-14 10:00:00' },
    { id: 'b', created_at: '2026-12-14 10:00:00' },
  ];
  assert.deepEqual(list.sort(byNewestSession).map((s) => s.id), ['b', 'a', 'old']);
});
