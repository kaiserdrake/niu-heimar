import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ProjectConfig } from '../src/types.js';
import { WorkspaceService } from '../src/workspace.js';

test('the VCS overview reports the identity git will commit with', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-ident-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
  try {
    git('init', '-q');
    git('config', 'user.name', 'Repo Person');
    git('config', 'user.email', 'repo@example.test');
    const project = { id: 'p', name: 'p', type: 'local', path: dir, domain: 'PERSONAL' } as unknown as ProjectConfig;
    const workspace = Object.create(WorkspaceService.prototype) as WorkspaceService;
    const { commitIdentity } = await workspace.getVcsOverview(project);
    assert.deepEqual(commitIdentity, { name: 'Repo Person', email: 'repo@example.test', scope: 'local' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
