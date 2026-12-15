import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { missingWorktreeError } from '../src/sessionWorktree.js';

test('only a missing worktree folder is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-wtm-'));
  try {
    const present = path.join(dir, '.worktrees', 'p', 'sess-a');
    fs.mkdirSync(present, { recursive: true });
    assert.equal(missingWorktreeError(present), null);
    // A project folder that is not a worktree keeps its own handling.
    assert.equal(missingWorktreeError(path.join(dir, 'gone')), null);
    assert.equal(missingWorktreeError(null), null);
    const gone = path.join(dir, '.worktrees', 'p', 'sess-b');
    assert.match(missingWorktreeError(gone, 'wt/sess-b-p')!, /missing.*git worktree add .*sess-b wt\/sess-b-p/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
