import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createSessionDirectory } from '../src/sessionDirectory.js';
import type { SessionRecord, WorkspaceConfigFile } from '../src/types.js';
import { hiddenProjectDomains, WorkspaceService } from '../src/workspace.js';

function fixture(t: TestContext) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-directory-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cache = path.join(temp, 'cache.json');
  const machine: WorkspaceConfigFile['machines'][number] = {
    id: 'remote', type: 'ssh', host: 'server', name: 'Server', sshAlias: 'user@server',
    domains: [{ name: 'WORK', vcs: 'gitlab', allowPersonalMcps: false,
      projects: [{ id: 'p', name: 'P', path: '/custom/WORK/p' }] }],
    hiddenProjects: ['/outside/private', '/legacy'],
    hiddenProjectDomains: { '/outside/private': 'WORK' },
  };
  const config: WorkspaceConfigFile = { machines: [machine], workGitHosts: ['corp.example'] };
  const probe = { main: '', url: '', work: '', exitCode: 0, truncated: false, canonical: '', calls: 0 };
  const runner: Pick<WorkspaceService, 'runCommand'> = {
    async runCommand(project, script, cwd, opts) {
      probe.calls++;
      assert.equal(project.id, '');
      assert.equal(cwd, '/');
      assert.equal(opts?.timeout, 10_000);
      const [requested, ...items] = opts!.input!.split('\0');
      assert.ok(!script.includes('$(touch injected)'));
      const expand = (p: string) => path.resolve(p.replace(/^~(?=\/|$)/, '/home/user'));
      const fields = ['directory-v1', probe.canonical || expand(requested), 'rw'];
      const remote = (url: string) => url ? 'origin\t' + url + ' (fetch)' : '';
      for (let i = 0; items[i] !== 'end'; i += 2) {
        fields.push(expand(items[i + 1]));
        if (items[i] === 'work') fields.push('', remote(probe.work));
      }
      fields.push(probe.main, remote(probe.url));
      if (!probe.truncated) fields.push('end', '');
      return { stdout: fields.join('\0'), stderr: '', exitCode: probe.exitCode };
    },
  };
  const service = () => createSessionDirectory(runner, () => config, cache);
  const check = (p: string) => service().checkDirectory(machine.id, p);
  return { machine, probe, service, check, temp, cache };
}

test('whole components, inferred roots, deepest projects and hidden domains', async t => {
  const { check, machine } = fixture(t);
  assert.equal((await check('/neutral')).domain, 'EXTRAS');
  assert.equal((await check('~/WORKSPACE/WORK2/foo')).domain, 'EXTRAS');
  assert.equal((await check('/custom/WORK/other')).domain, 'WORK');
  assert.equal((await check('/custom/WORK/p/src')).project?.id, 'p');
  assert.equal((await check('/outside/private/sub')).domain, 'WORK');
  await assert.rejects(check('/outside'), { code: 'directory_blocked' });
  await assert.rejects(check('/legacy/sub'), { code: 'domain_uncertain' });
  assert.deepEqual(hiddenProjectDomains(machine, ['/custom/WORK/p', '/outside/private', '/legacy']),
    { '/custom/WORK/p': 'WORK', '/outside/private': 'WORK' });
  machine.workspaceRoot = '/new';
  assert.equal((await check('/new/PERSONAL/foo')).domain, 'PERSONAL');
  await assert.rejects(check('/new'), { code: 'directory_blocked' });
});

test('canonical path, linked worktrees, conflicts and failed checks', async t => {
  const { check, probe } = fixture(t);
  probe.canonical = '/custom/WORK/p';
  assert.equal((await check('/alias')).domain, 'WORK');
  probe.canonical = '';
  probe.main = '/custom/WORK/p';
  assert.equal((await check('/outside-link')).domain, 'WORK');
  await assert.rejects(check('/custom/PERSONAL/foo'), { code: 'domain_uncertain' });
  probe.exitCode = 46;
  await assert.rejects(check('/scratch'), { code: 'domain_uncertain' });
  probe.exitCode = 0;
  probe.truncated = true;
  await assert.rejects(check('/scratch'), { code: 'domain_uncertain' });
});

test('WORK remotes persist across machines without retaining credentials', async t => {
  const { check, machine, probe, cache } = fixture(t);
  probe.work = 'https://someone:secret@github.com/Org/Repo.git';
  await check('/custom/WORK/p');
  assert.ok(!fs.readFileSync(cache, 'utf8').includes('secret'));
  probe.exitCode = 255;
  await assert.rejects(check('/scratch'), { code: 'machine_unreachable' });
  machine.id = 'another';
  machine.sshAlias = 'another';
  probe.exitCode = 0;
  probe.work = '';
  probe.url = 'git@github.com:Org/Repo.git';
  assert.equal((await check('/scratch')).domain, 'WORK');
  probe.url = 'git@github.com:Org/Repo2.git';
  assert.equal((await check('/scratch')).domain, 'EXTRAS');
  probe.url = 'ssh://git@corp.example/team/project';
  assert.equal((await check('/scratch')).domain, 'WORK');
  probe.url = 'ssh://git@corp.example.evil/team/project';
  assert.equal((await check('/scratch')).domain, 'EXTRAS');
  probe.work = 'git@internal.example:work/api';
  probe.url = 'https://internal.example/other';
  assert.equal((await check('/scratch')).domain, 'WORK');
});

test('blocked paths, invalid input and shell metacharacters', async t => {
  const { check, probe } = fixture(t);
  for (const p of ['relative', '~other', '/a\nb', '/a\0b', '/'.repeat(4097)]) {
    await assert.rejects(check(p), { code: 'directory_invalid' });
  }
  assert.equal(probe.calls, 0);
  for (const p of ['/', '~', '~/WORKSPACE', '/proc/self', '/dev', '/sys', '~/.aws', '~/.ssh',
    '~/.codex', '~/WORKSPACE/.vault/WORK', '~/.local/state', '~/.local/state/niu-heimar-ide']) {
    await assert.rejects(check(p), { code: 'directory_blocked' });
  }
  const unusual = "/tmp/a b';$(touch injected)";
  assert.equal((await check(unusual)).path, unusual);
});

test('check before start rejects changed machines, domains and canonical paths', async t => {
  const { service, probe } = fixture(t);
  const session = { workspace_mode: 'directory', machine_id: 'remote', machine_target: 'old',
    project_domain: 'WORK', worktree_path: '/scratch' } as SessionRecord;
  const { assertDirectoryReady } = service();
  await assert.rejects(assertDirectoryReady(session), { code: 'machine_changed' });
  assert.equal(probe.calls, 0);
  session.machine_target = 'user@server';
  await assert.rejects(assertDirectoryReady(session), { code: 'domain_changed' });
  probe.canonical = '/custom/WORK/p';
  await assert.rejects(assertDirectoryReady(session), { code: 'directory_blocked' });
});

test('local probe resolves real symlinks and refuses broken Git metadata', async t => {
  const { machine, temp, cache } = fixture(t);
  machine.type = 'local';
  machine.workspaceRoot = temp;
  machine.domains = [];
  machine.hiddenProjects = [];
  const { checkDirectory } = createSessionDirectory(new WorkspaceService(), () => ({ machines: [machine] }), cache);
  for (const p of ['/', '~', '~/WORKSPACE', '/proc', '~/.ssh']) {
    if (p.startsWith('~/') && !fs.existsSync(path.join(os.homedir(), p.slice(2)))) continue;
    await assert.rejects(checkDirectory(machine.id, p), { code: 'directory_blocked' });
  }
  const folder = path.join(temp, 'WORK', "quoted ' ; $(false)");
  fs.mkdirSync(folder, { recursive: true });
  const alias = path.join(temp, 'alias');
  fs.symlinkSync(folder, alias);
  const checked = await checkDirectory(machine.id, alias);
  assert.equal(checked.domain, 'WORK');
  assert.equal(checked.path, fs.realpathSync(folder));
  fs.writeFileSync(path.join(folder, '.git'), 'invalid');
  await assert.rejects(checkDirectory(machine.id, alias), { code: 'domain_uncertain' });
});

test('directory browser allows navigation but omits protected targets and files', async t => {
  const { machine, temp, cache } = fixture(t);
  machine.type = 'local';
  machine.workspaceRoot = temp;
  machine.domains = [];
  machine.hiddenProjects = [];
  const service = createSessionDirectory(new WorkspaceService(), () => ({ machines: [machine] }), cache);
  const name = "a b';$(false)";
  fs.mkdirSync(path.join(temp, name));
  fs.mkdirSync(path.join(temp, '.hidden'));
  fs.writeFileSync(path.join(temp, 'file'), 'private');
  fs.symlinkSync(path.join(temp, name), path.join(temp, 'alias'));
  fs.symlinkSync('/proc', path.join(temp, 'protected'));
  const listing = await service.listDirectory(machine.id, temp, false);
  assert.equal(listing.selectable, false);
  assert.equal(listing.parent, path.dirname(temp));
  assert.deepEqual(listing.folders, [name, 'alias']);
  assert.equal(listing.truncated, false);
  const shown = await service.listDirectory(machine.id, temp, true);
  assert.deepEqual(shown.folders, ['.hidden', name, 'alias']);
  const child = await service.listDirectory(machine.id, path.join(temp, 'alias'), false);
  assert.equal(child.path, path.join(temp, name));
  assert.equal(child.selectable, true);
  await assert.rejects(service.listDirectory(machine.id, path.join(temp, 'protected'), true),
    { code: 'directory_blocked' });
});

test('directory browser caps visible folders at 500', async t => {
  const { machine, temp, cache } = fixture(t);
  machine.type = 'local';
  machine.domains = [];
  machine.hiddenProjects = [];
  const service = createSessionDirectory(new WorkspaceService(), () => ({ machines: [machine] }), cache);
  for (let i = 0; i <= 500; i++) fs.mkdirSync(path.join(temp, String(i)));
  const listing = await service.listDirectory(machine.id, temp, false);
  assert.equal(listing.folders.length, 500);
  assert.equal(listing.truncated, true);
});
