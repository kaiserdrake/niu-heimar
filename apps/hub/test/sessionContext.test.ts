import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionContext, usesVault } from '../src/sessionContext.js';
import { remoteLaunchFolder } from '../src/sessionDirectory.js';
import type { ProjectConfig, WorkspaceConfigFile } from '../src/types.js';
import { setup } from './vaultHelpers.js';

test('a directory on a projectless machine keeps WORK scope without vault access', t => {
  const { db, cleanup } = setup();
  t.after(cleanup);
  const machines: WorkspaceConfigFile['machines'] = [
    { id: 'remote', name: 'Remote', type: 'ssh', host: 'host', sshAlias: 'target', domains: [] },
  ];
  const projects = new Map<string, ProjectConfig>();
  const context = createSessionContext(projects, () => machines, id => db.getSession(id));
  const session = db.createSession({
    id: 'sess-dir', title: 'Directory', workspaceMode: 'directory', projectDomain: 'WORK',
    machineId: 'remote', machineTarget: 'target', worktreePath: '/remote/path',
  });
  assert.equal(session.project_id, 'dir:sess-dir');
  assert.equal(session.worktree_enabled, 0);
  assert.equal(session.worktree_branch, null);
  assert.equal(usesVault(session), false);
  assert.equal(context.vaultSessionInfo(session.id), undefined);
  assert.equal(context.projectForSession(session)?.allowPersonalMcps, false);
  assert.equal(context.projectForSession(session)?.path, '/remote/path');
  assert.equal(context.agentCwd(session), remoteLaunchFolder(session.id));
  assert.equal(projects.size, 0);
  machines[0].sshAlias = 'other';
  assert.equal(context.projectForSession(session), undefined);
  assert.throws(() => context.agentCwd(session));
  machines.pop();
  assert.equal(context.projectForSession(session), undefined);
  assert.deepEqual(context.sessionScope(session), { id: session.id, domain: 'WORK', archived: false });
});

test('project sessions retain the configured project, worktree and vault domain', t => {
  const { db, cleanup } = setup();
  t.after(cleanup);
  const project: ProjectConfig = {
    id: 'p', name: 'Project', path: '/repo', machineId: 'hub', type: 'local', host: 'localhost',
    domain: 'PERSONAL', vcs: 'github', allowPersonalMcps: true,
  };
  const context = createSessionContext(new Map([[project.id, project]]), () => [], id => db.getSession(id));
  const session = db.createSession({
    id: 'sess-project', title: 'Project', projectId: project.id, projectDomain: project.domain,
    worktreeEnabled: true, worktreePath: '/tree', worktreeBranch: 'branch',
  });
  assert.equal(session.workspace_mode, 'project');
  assert.equal(context.projectForSession(session), project);
  assert.equal(context.agentCwd(session), '/tree');
  assert.deepEqual(context.vaultSessionInfo(session.id), {
    id: session.id, domain: project.domain, projectId: project.id, archived: false,
  });
  project.domain = 'WORK';
  assert.equal(context.vaultSessionInfo(session.id), undefined);
});
