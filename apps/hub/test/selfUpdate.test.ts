import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { selfUpdateStatus } from '../src/selfUpdate.js';

test('tracks the configured upstream without fetching or moving refs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'niu-remote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args,
  ], { cwd, encoding: 'utf8' }).trim();
  git(dir, 'init', '-q', '-b', 'primary');
  git(dir, 'commit', '-qm', 'base', '--allow-empty');
  assert.equal((await selfUpdateStatus(dir)).selfUpdateAvailable, null);
  const local = join(dir, 'checkout');
  git(dir, 'clone', '-q', '-o', 'source', dir, local);
  git(local, 'branch', '-m', 'different');
  const available = async () => (await selfUpdateStatus(local)).selfUpdateAvailable;
  assert.equal(await available(), false);
  git(local, 'commit', '-qm', 'ahead', '--allow-empty');
  assert.equal(await available(), false);
  git(local, 'switch', '-qc', 'tracking', '--track', 'source/primary');
  git(dir, 'commit', '-qm', 'new', '--allow-empty');
  const refs = git(local, 'show-ref');
  assert.equal(await available(), true);
  assert.equal(git(local, 'show-ref'), refs);
  assert.equal(git(local, 'cat-file', '--batch-check', '--batch-all-objects').includes(git(dir, 'rev-parse', 'HEAD')), false);
  writeFileSync(join(local, 'dirty'), 'edit');
  assert.equal((await selfUpdateStatus(local)).checkoutDirty, true);
  git(local, 'switch', '-q', '--detach');
  assert.equal(await available(), null);
});
