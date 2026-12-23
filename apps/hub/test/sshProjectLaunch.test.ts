import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { remoteCommitFormat } from '../src/commitFormat.js';
import { HerdrCoreBridge } from '../src/herdr.js';
import { createProjectSession } from '../src/sessionWorktree.js';
import { createSessionContext, replaceAgent } from '../src/sessionContext.js';
import { createRemoteLaunchFolder, createSessionDirectory, remoteLaunchFolder } from '../src/sessionDirectory.js';
import type { AgentRunRecord, ProjectConfig, WorkspaceConfigFile } from '../src/types.js';
import { WorkspaceService } from '../src/workspace.js';
import { setup } from './vaultHelpers.js';

function fixture(t: TestContext) {
  const { db, tmp, cleanup } = setup();
  const { HOME, PATH } = process.env;
  process.env.HOME = process.env.PATH = tmp;
  t.after(() => {
    Object.assign(process.env, { HOME, PATH });
    cleanup();
  });
  const project: ProjectConfig = {
    id: 'pw', name: 'Remote', path: '~/WORKSPACE/WORK/Remote', machineId: 'server',
    type: 'ssh', host: 'host', sshAlias: 'alias', domain: 'WORK', allowPersonalMcps: false, vcs: 'gitlab',
  };
  const machines: WorkspaceConfigFile['machines'] = [{
    id: 'server', name: 'Server', type: 'ssh', host: 'host', sshAlias: 'alias',
    domains: [{ name: 'WORK', vcs: 'gitlab', allowPersonalMcps: false, projects: [project] }],
  }];
  const session = db.createSession({
    id: 'w1', title: 'Remote', projectId: project.id, projectDomain: project.domain,
    worktreeEnabled: true, worktreeBranch: 'wt/w1', worktreePath: '~/WORKSPACE/WORK/.worktrees/Remote/w1',
  });
  const context = createSessionContext(new Map([[project.id, project]]), () => machines, id => db.getSession(id));
  const probe = { code: 0, calls: 0, main: '', path: '', access: 'rw' };
  const directories = createSessionDirectory({
    async runCommand(machine, script, cwd, options) {
      probe.calls++;
      const [requested, ...items] = options!.input!.split('\0');
      if (script.startsWith('browse_mode=project')) assert.ok(!items.includes('work'));
      assert.equal(machine.sshAlias, 'alias');
      assert.equal(options?.timeout, 10000);
      const expand = (p: string) => p.replace(/^~/, '/remote');
      const fields = ['directory-v1', probe.path || expand(requested), probe.access];
      for (let i = 0; items[i] !== 'end'; i += 2) {
        fields.push(expand(items[i + 1]));
        if (items[i] === 'work') fields.push('', '');
      }
      fields.push(probe.main, '', 'end', '');
      return { exitCode: probe.code, stdout: fields.join('\0'), stderr: '' };
    },
  }, () => ({ machines }), path.join(tmp, 'cache'));
  return { session, project, probe, directories, context, db, tmp };
}

test('SSH replacement checks readiness before retiring the live lead', async t => {
  const { session, project, context, probe, directories, db } = fixture(t);
  let retired = false;
  const restart = () => replaceAgent(context.isRemoteSession(session), async () => { retired = true; }, async () => {
    await context.projectLaunch(session, directories, () => false);
    return { simulated: false };
  });
  probe.code = 255;
  await assert.rejects(restart(), { code: 'machine_unreachable' });
  probe.code = 44;
  await assert.rejects(restart(), /alias.*git worktree add/);
  probe.code = 45;
  await assert.rejects(restart(), { code: 'directory_invalid' });
  probe.code = 0;
  probe.main = '/remote/WORKSPACE/PERSONAL/repo';
  await assert.rejects(restart(), { code: 'domain_changed' });
  probe.path = probe.main;
  probe.main = '';
  await assert.rejects(restart(), { code: 'domain_changed' });
  probe.path = '';
  project.domain = 'PERSONAL';
  await assert.rejects(restart(), { code: 'domain_changed' });
  project.domain = 'WORK';
  await replaceAgent(true, async () => { retired = true; }, async () => ({ simulated: true }));
  assert.equal(retired, false);
  db.updateSessionStatus(session.id, 'archived');
  await assert.rejects(restart(), /cannot start/);
  assert.equal(retired, false);
  db.updateSessionStatus(session.id, 'active');
  probe.access = 'ro';
  const launch = await context.projectLaunch(session, directories, () => false, 'codex');
  assert.match(launch!.brief, /read-only/);
  assert.match(launch!.brief, /approval/);
  assert.match(launch!.brief, /Never run gh/);
  await restart();
  assert.equal(retired, true);
});

for (const mode of ['project', 'directory'] as const) {
  test(`SSH ${mode} lead, worker, retry, fallback and one-shot use only the verified folder`, async t => {
    const { session, directories, context, probe, tmp, db } = fixture(t);
    const s = mode === 'project' ? session : db.createSession({
      id: 'folder', title: 'Directory', workspaceMode: 'directory', projectDomain: 'WORK',
      machineId: 'server', machineTarget: 'alias', worktreePath: '/remote/WORKSPACE/WORK/Remote',
    });
    const expected = remoteLaunchFolder(s.id);
    if (mode === 'directory') {
      await assert.rejects(directories.assertDirectoryReady(s), { code: 'directory_missing' });
      createRemoteLaunchFolder(s.id);
    }
    const hc = path.join(tmp, 'hc');
    fs.writeFileSync(hc, '#!/bin/sh\n[ "$1" = run ] || exit 1\nprintf "%s" "$6" > "$HOME/args"\necho t12\n', { mode: 0o700 });
    fs.writeFileSync(path.join(tmp, 'claude'), '#!/bin/sh\npwd > "$HOME/actual"\n', { mode: 0o700 });
    const bridge = new HerdrCoreBridge(hc);
    bridge.listTerminals = async () => [];
    bridge.sessionLaunch = async (_, provider) => mode === 'project'
      ? context.projectLaunch(s, directories, () => false, provider)
      : { cwd: (await directories.assertDirectoryReady(s))!, brief: 'Directory SSH brief' };
    const samePath = path.join(tmp, 'existing');
    fs.mkdirSync(samePath);
    const params = { sessionId: s.id, sessionTitle: s.title, name: 'Agent', provider: 'claude' as const, model: 'test', cwd: samePath };
    const before = probe.calls;
    for (const [role, cwd] of [['orchestrator', tmp], ['worker', samePath], ['worker', process.cwd()]]) {
      const result = await bridge.spawnInteractiveAgent({ ...params, role, cwd });
      assert.equal(result.simulated, false);
      assert.equal(fs.readFileSync(path.join(tmp, 'args'), 'utf8'), expected);
    }
    assert.equal((await bridge.sendMessage('t1', 'hello', params)).deliveredVia, 'headless');
    assert.equal(fs.readFileSync(path.join(tmp, 'actual'), 'utf8').trim(), expected);
    assert.deepEqual(await bridge.oneShotLaunch(s.id, 'claude', process.cwd()), { cwd: expected, codexFlags: [] });
    assert.equal(probe.calls - before, 5);
    if (mode === 'project') {
      assert.deepEqual(await bridge.oneShotLaunch(s.id, 'codex', samePath), { cwd: expected, codexFlags: ['--skip-git-repo-check'] });
      await assert.rejects(bridge.sendMessage('t1', 'hello', { ...params, provider: 'codex' }), /SSH approval/);
    }
    const terminal = { state: 'live', cwd: tmp, labels: { session: s.id } };
    assert.equal(context.wrongLaunchFolder(s, terminal), true);
    assert.equal(context.wrongLaunchFolder(s, { ...terminal, labels: { session: 'other' } }), false);
    assert.equal(context.wrongLaunchFolder(s, { ...terminal, cwd: expected }), false);
  });
}

test('exact SSH launch folder wins over simultaneous Codex starts and same-named local paths', t => {
  const { context, session, project } = fixture(t);
  const startedAt = Date.UTC(2026, 0, 1);
  const agents = ['other', session.id].map(session_id => ({ session_id, created_at: '2026-01-01 00:00:00' })) as AgentRunRecord[];
  const match = context.matchCodexRun([session], agents);
  const result = match({ cwd: remoteLaunchFolder(session.id), startedAt });
  assert.equal(result.agent, agents[1]);
  assert.equal(result.session?.project_domain, 'WORK');
  project.path = '/repo';
  const external = context.matchCodexRun([session], [])({ cwd: project.path, startedAt });
  assert.equal(external.project, undefined);
  assert.equal(external.session, undefined);
});

test('SSH worktree failure prevents session insertion, only confirmed non-repositories fall back', async t => {
  const { project, db } = fixture(t);
  const workspace = new WorkspaceService();
  const result = { stdout: '', stderr: 'offline', exitCode: 255 };
  workspace.runCommand = async () => result;
  const create = () => createProjectSession(db, workspace, project,
    { id: 'new', title: 'New', useWorktree: true }, () => []);
  for (const code of [255, 1, 3]) {
    result.exitCode = code;
    await assert.rejects(create(), /Cannot create worktree/);
    assert.equal(db.getSession('new'), undefined);
  }
  result.stdout = 'NIU_NON_REPO';
  assert.equal((await create()).worktree_path, project.path);
});

test('remote commit format is bounded and never falls back to a hub .gitmessage', async t => {
  const { project, tmp } = fixture(t);
  fs.writeFileSync(path.join(tmp, '.gitmessage'), 'hub');
  const result = { exitCode: 0, stdout: '__NIU_GITMESSAGE__\0remote', stderr: '' };
  const read = () => remoteCommitFormat({ runCommand: async (_, command, folder) => {
    assert.equal(folder, project.path);
    assert.match(command, /nofollow/);
    return result;
  } }, project, project.path, tmp);
  assert.equal((await read()).template, 'remote');
  result.stdout += 'x'.repeat(16384);
  assert.ok((await read()).warning);
  result.exitCode = 255;
  assert.equal((await read()).hasGitmessage, false);
});

test('local project keeps its checkout, launch flags and retirement order', async t => {
  const { project, session, directories, context, probe, tmp } = fixture(t);
  project.type = 'local';
  session.worktree_path = tmp;
  const bridge = new HerdrCoreBridge('/bin/false');
  bridge.sessionLaunch = (_, provider) => context.projectLaunch(session, directories, () => false, provider);
  assert.equal(context.agentCwd(session), tmp);
  assert.deepEqual(await bridge.oneShotLaunch(session.id, 'codex', tmp), { cwd: tmp, codexFlags: [] });
  assert.equal(probe.calls, 0);
  const steps: string[] = [];
  await replaceAgent(context.isRemoteSession(session), async () => { steps.push('retire'); },
    async () => { steps.push('start'); return { simulated: false }; });
  assert.deepEqual(steps, ['retire', 'start']);
});

test('project launch creates missing folders but refuses symlinks and rechecks the lock', async t => {
  const { context, session, directories, tmp } = fixture(t);
  const cwd = context.agentCwd(session);
  assert.equal(fs.existsSync(cwd), false);
  await assert.rejects(context.projectLaunch(session, directories, () => true), /cannot start/);
  assert.deepEqual(fs.readdirSync(cwd), []);
  fs.rmdirSync(cwd);
  fs.symlinkSync(tmp, cwd);
  await assert.rejects(context.projectLaunch(session, directories, () => false), { code: 'directory_blocked' });
});
