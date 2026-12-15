import assert from 'node:assert/strict';
import test from 'node:test';
import { sortBreakdown } from '../src/components/UsageBreakdown';

const row = (label: string, inputTokens: number, outputTokens: number) => ({ key: label, label, requests: 1, inputTokens, outputTokens });

test('breakdown rows are ordered by total tokens, ties alphabetical, empty rows dropped', () => {
  const rows = [row('b', 5, 5), row('a', 10, 0), row('big', 100, 50), row('none', 0, 0)];
  assert.deepEqual(sortBreakdown(rows).map(r => r.label), ['big', 'a', 'b']);
  assert.equal(rows.length, 4);
});
