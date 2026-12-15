import assert from 'node:assert/strict';
import test from 'node:test';
import { compareWorktrees } from '../src/lib/worktreeOrder';

test('oldest archives first, then orphans, then oldest active sessions', () => {
  const rows = [
    { status: 'active', createdAt: '2024-03-01', archivedAt: null },
    { status: 'archived', createdAt: '2020-01-01', archivedAt: '2025-01-01' },
    { status: 'orphaned', createdAt: null, archivedAt: null },
    { status: 'active', createdAt: '2019-01-01', archivedAt: null },
    { status: 'archived', createdAt: '2021-01-01', archivedAt: '2024-01-01' },
  ];
  assert.deepEqual([...rows].sort(compareWorktrees), [rows[4], rows[1], rows[2], rows[3], rows[0]]);
});
