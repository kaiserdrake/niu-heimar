import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { WorkspaceService } from '../src/workspace.js';
import { registerWorktreeRoutes } from '../src/worktreeRoutes.js';
import type { ProjectConfig, SessionRecord } from '../src/types.js';

test('usage merges Git and disk, skips bootstrap, and isolates project failures', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "niu's usage-"));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=test', '-c', 'user.email=t@example.invalid', ...args,
  ], { cwd: repo, stdio: 'pipe' });
  git('init');
  git('commit', '--allow-empty', '-m', 'base');
  const base = path.join(tmp, '.worktrees', 'repo');
  const active = path.join(base, 'active');
  const orphan = path.join(base, "unused ' folder");
  const registered = path.join(tmp, '.worktrees', 'old', 'registered');
  git('worktree', 'add', '-b', 'topic', active);
  git('worktree', 'add', '-b', 'other', registered);
  fs.mkdirSync(orphan);
  fs.writeFileSync(path.join(orphan, 'data'), 'x'.repeat(8192));
  const project = { id: 'p', name: 'repo', domain: 'PERSONAL', type: 'local', path: repo } as ProjectConfig;
  const session = (id: string, folder: string, status = 'active') =>
    ({ id, project_id: 'p', title: id, status, worktree_path: folder }) as SessionRecord;
  registerWorktreeRoutes(app, {
    projects: () => [project, { ...project, domain: 'WORK', id: 'offline', path: path.join(tmp, 'absent') }],
    sessions: () => [session('a', active), session('bootstrap', repo),
      session('b', path.join(base, 'missing'), 'archived')],
    workspace: new WorkspaceService(),
  });
  const res = await app.inject('/api/worktrees/usage');
  assert.equal(res.statusCode, 200);
  const { projects: [ok, failed], totalBytes } = res.json();
  assert.ok(failed.error);
  assert.equal(ok.error, null);
  const rows = Object.fromEntries(ok.worktrees.map((row: { path: string }) => [row.path, row]));
  assert.equal(ok.worktrees.length, 4);
  assert.equal(rows[active].sessionId, 'a');
  assert.equal(rows[active].branch, 'topic');
  assert.equal(rows[registered].branch, 'other');
  assert.equal(rows[registered].status, 'orphaned');
  assert.equal(rows[orphan].status, 'orphaned');
  assert.equal(rows[path.join(base, 'missing')].exists, false);
  assert.equal(rows[path.join(base, 'missing')].status, 'archived');
  const bytes = (dir: string) => parseInt(execFileSync('du', ['-sk', dir], { encoding: 'utf8' }), 10) * 1024;
  assert.equal(totalBytes, bytes(active) + bytes(orphan) + bytes(registered));
});

test('SSH resolves archived session paths against the remote home and counts them once', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-remote-'));
  const app = Fastify();
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(tmp, 'ssh'), [
    '#!/bin/sh',
    'while [ $# -gt 2 ]; do shift; done',
    '[ "$1" = remote ] || exit 1',
    'export HOME="$(dirname "$0")"',
    'exec sh -c "$2"',
  ].join('\n'), { mode: 0o755 });
  process.env.PATH = `${tmp}:${originalPath}`;
  execFileSync('git', ['init', '-q', path.join(tmp, 'repo')]);
  const folder = path.join(tmp, '.worktrees', 'repo', 'a');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'file'), 'data');
  registerWorktreeRoutes(app, {
    projects: () => [{ id: 'p', name: 'repo', type: 'ssh', host: 'remote',
      domain: 'WORK', path: '~/repo' } as ProjectConfig],
    sessions: () => [{ id: 'a', project_id: 'p', status: 'archived',
      worktree_path: '~/.worktrees/repo/a' } as SessionRecord],
    workspace: new WorkspaceService(),
  });
  const { projects: [project], totalBytes } = (await app.inject('/api/worktrees/usage')).json();
  assert.equal(project.error, null);
  assert.equal(project.worktrees.length, 1);
  assert.equal(project.worktrees[0].status, 'archived');
  assert.equal(project.worktrees[0].path, folder);
  assert.ok(totalBytes > 0);
});
