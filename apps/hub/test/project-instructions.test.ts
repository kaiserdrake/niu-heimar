import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { createPairingCode, registerPairing } from '../src/pairing.js';
import { ProjectInstructions, inspectInstructions, workerInstructions } from '../src/projectInstructions.js';
import type { ProjectConfig } from '../src/types.js';
import { PROJECTS, setup } from './vaultHelpers.js';

const marked = '# Summary\none\n<!-- END_SUMMARY -->\n\n# Instructions\ntwo\n<!-- END_INSTRUCTIONS -->\nafter\n';
const invalid = [
  'plain', marked.split('# Instructions')[0], marked.slice(marked.indexOf('# Instructions')),
  marked.replace('<!-- END_SUMMARY -->', ' <!-- END_SUMMARY -->'),
  marked.replace('END_SUMMARY', 'X').replace('END_INSTRUCTIONS', 'END_SUMMARY').replace('X', 'END_INSTRUCTIONS'),
  marked.replaceAll('\n', '\r\n'), marked.replace('# Instructions', 'Instructions'),
];
const url = '/api/projects/p1/instructions';
function fixture(t: TestContext) {
  const e = setup({ project: id => PROJECTS[id] });
  const project: ProjectConfig = { ...PROJECTS.p1, path: path.join(e.tmp, "main's folder"),
    host: 'localhost', type: 'local', vcs: 'other', allowPersonalMcps: false };
  const tree = path.join(e.tmp, 'tree');
  fs.mkdirSync(project.path);
  fs.mkdirSync(tree);
  const remote = { stdout: '', stderr: '', exitCode: 0 };
  const service = new ProjectInstructions(e.db, e.vault, { runCommand: async () => remote });
  const projects = new Map([[project.id, project]]);
  const app = Fastify();
  const oldMode = process.env.NIU_PAIRING_MODE;
  process.env.NIU_PAIRING_MODE = 'remote';
  registerPairing(app);
  service.register(app, projects);
  t.after(async () => {
    await app.close();
    if (oldMode === undefined) delete process.env.NIU_PAIRING_MODE;
    else process.env.NIU_PAIRING_MODE = oldMode;
    e.cleanup();
  });
  const approve = () => e.db.db.prepare('INSERT INTO project_instructions VALUES (?,?,?,?)')
    .run(project.domain, project.id, marked, new Date().toISOString());
  return { ...e, app, project, tree, service, projects, approve, remote,
    main: path.join(project.path, 'DEVNOTES.md'), branch: path.join(tree, 'DEVNOTES.md'),
    copy: path.join(e.tmp, 'state/instructions/PERSONAL/p1.md') };
}

function slices(block: string, cwd: string) {
  const commands = [...block.matchAll(/^  `([^`]+)`$/gm)];
  assert.equal(commands.length, 2);
  return commands.map(([, command]) => spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8' }).stdout);
}

test('marker table with and without approval, switching, warnings and token limits', async t => {
  const e = fixture(t);
  for (const approved of [false, true]) {
    if (approved) e.approve();
    for (const text of [null, ...invalid, marked]) {
      if (text === null) fs.rmSync(e.main, { force: true });
      else fs.writeFileSync(e.main, text);
      const result = await e.service.select(e.project);
      assert.equal(result.source, text === marked ? 'devnotes' : approved ? 'vault' : 'none');
      if (result.source === 'none') assert.equal(result.block, '');
      else assert.doesNotMatch(result.block, /\none\n/);
      if (text && text !== marked) {
        assert.match(result.warnings[0], approved ? /Using approved/ : /No instructions/);
        assert.doesNotMatch(result.block, /DEVNOTES/);
      }
      if (text === marked && approved) assert.match(result.warnings[0], /replaces approved/);
    }
  }
  const big = marked.replace('one', 'x'.repeat(3200)).replace('two', 'y'.repeat(8000));
  fs.writeFileSync(e.main, big);
  const result = await e.service.select(e.project);
  assert.equal(result.source, 'devnotes');
  assert.equal(result.devnotes?.overLimit.length, 2);
  assert.equal(result.warnings.length, 3);
  assert.deepEqual(inspectInstructions(marked).tokens, { summary: 4, instructions: 5 });
});

test('main only on absence, guards after marker loss, fresh worker block and domain isolation', async t => {
  const e = fixture(t);
  e.approve();
  fs.writeFileSync(e.main, marked);
  e.db.createSession({ id: 's', title: 'task', projectId: 'p1', projectDomain: 'PERSONAL',
    worktreeEnabled: true, worktreePath: e.tree, worktreeBranch: 'topic' });
  const brief = () => e.service.brief('s', e.projects);
  const main = await brief();
  const expected = ['# Summary\none\n', '# Instructions\ntwo\n'];
  assert.deepEqual(slices(main, e.tree), expected);
  fs.writeFileSync(e.branch, marked);
  const branch = await brief();
  assert.deepEqual(slices(branch, e.tree), expected);
  fs.writeFileSync(e.branch, marked.replaceAll(/<!-- END_.* -->/g, ''));
  assert.deepEqual(slices(branch, e.tree), ['', '']);
  const vault = await brief();
  assert.match(vault, /vault, approved/);
  assert.deepEqual(slices(vault, e.tree), expected);
  const worker = workerInstructions('Discuss <niu-project-instructions>\n' + branch, vault);
  assert.equal(worker.match(/<niu-project-instructions source=/g)?.length, 1);
  assert.ok(worker.endsWith(vault));
  e.project.domain = 'WORK';
  assert.equal(await brief(), '');
  assert.equal((await e.service.select(e.project, e.tree)).source, 'none');
  assert.equal((await e.app.inject(url + '?sessionId=s')).statusCode, 404);
});

test('remote snapshots, missing, unmarked and transport errors', async t => {
  const e = fixture(t);
  e.project.type = 'ssh';
  e.approve();
  const select = () => e.service.select(e.project);
  e.remote.stdout = 'login\n__NIU_DEVNOTES__\0' + marked;
  const result = await select();
  assert.match(result.block, /SSH copy from \d{4}-/);
  assert.equal(result.source, 'devnotes');
  e.remote.stdout = '__NIU_DEVNOTES__\0plain';
  assert.equal((await select()).source, 'vault');
  assert.deepEqual(slices(result.block, e.tree), ['# Summary\none\n', '# Instructions\ntwo\n']);
  e.remote.exitCode = 44;
  assert.equal((await select()).source, 'vault');
  e.remote.exitCode = 255;
  const offline = await select();
  assert.equal(offline.source, 'unknown');
  assert.equal(offline.status, 'ssh_unreachable');
  assert.deepEqual(offline.warnings, [offline.block]);
  assert.match(offline.block, /could not be checked over SSH/);
});

test('paired editor, stale approval, external edits, raw markers and frontmatter-free exports', async t => {
  const e = fixture(t);
  const { code } = await createPairingCode();
  const paired = await e.app.inject({ method: 'POST', url: '/api/pair/redeem', payload: { code } });
  const token = paired.cookies[0].value;
  const headers = { cookie: 'niu_pair=' + token };
  const get = async () => (await e.app.inject({ url, headers })).json();
  assert.equal((await e.app.inject({ url, headers: { authorization: 'Bearer ' + token } })).statusCode, 401);
  const revision = (await get()).revision;
  const save = (body: string, auth: Record<string, string> = headers) =>
    e.app.inject({ url, method: 'PUT', headers: auth, payload: { revision, body } });
  const approve = (revision: string) => e.app.inject({ url: url + '/approve', method: 'POST', headers, payload: { revision } });
  assert.equal((await save(marked, {})).statusCode, 401);
  assert.equal((await save(marked, { authorization: 'Bearer ' + token })).statusCode, 401);
  process.env.NIU_PAIRING_MODE = 'off';
  assert.equal((await save(marked)).statusCode, 403);
  assert.equal((await approve(revision)).statusCode, 403);
  process.env.NIU_PAIRING_MODE = 'remote';
  for (const text of [...invalid, marked.replace('one', 'x'.repeat(3200)), marked.replace('two', 'y'.repeat(8000))]) {
    assert.equal((await save(text)).statusCode, 422);
  }
  const saved = await save(marked);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().changed, false);
  const rel = e.vault.wikiBase(e.project, 'instructions').note!.relPath;
  assert.match(rel, /\/instructions\.md$/);
  const raw = e.read(rel);
  assert.match(raw, /^---/);
  const edit = (text: string) => {
    e.put(rel, raw.replace(marked, text));
    e.vault.reconcile();
  };
  edit(marked.replaceAll('\n', '\r\n'));
  assert.equal((await approve((await get()).revision)).statusCode, 422);
  const next = marked.replace('one', 'external');
  edit(next);
  const diff = await get();
  assert.equal(diff.live, next);
  assert.equal(diff.approved.body, marked);
  assert.equal(diff.changed, true);
  assert.equal((await approve(saved.json().revision)).statusCode, 409);
  await e.service.select(e.project);
  assert.equal(fs.readFileSync(e.copy, 'utf8'), marked);
  fs.writeFileSync(e.copy, 'tampered');
  await e.service.select(e.project);
  assert.equal(fs.readFileSync(e.copy, 'utf8'), marked);
  assert.equal((await approve(diff.revision)).statusCode, 200);
  await e.service.select(e.project);
  assert.equal(fs.readFileSync(e.copy, 'utf8'), next);
});

for (const type of ['local', 'ssh'] as const) {
  test(type + ' missing worktree falls through, links and directories stop the search', async t => {
    const e = fixture(t);
    e.project.type = type;
    // Exercise the remote probe itself against fixture paths, without a network connection.
    const service = new ProjectInstructions(e.db, e.vault, {
      async runCommand(_project, command, cwd, opts) {
        assert.equal(cwd, '~');
        const result = spawnSync('sh', ['-c', command], { cwd: e.tmp, encoding: 'utf8', maxBuffer: opts?.maxBuffer });
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status ?? 1 };
      },
    });
    e.approve();
    fs.rmdirSync(e.tree);
    const select = () => service.select(e.project, e.tree);
    assert.equal((await select()).source, 'vault');
    fs.writeFileSync(e.main, marked);
    const main = await select();
    assert.equal(main.location, 'main');
    assert.equal(main.source, 'devnotes');
    fs.mkdirSync(e.tree);
    fs.symlinkSync(e.main, e.branch);
    for (const kind of ['link', 'directory']) {
      if (kind === 'directory') {
        fs.unlinkSync(e.branch);
        fs.mkdirSync(e.branch);
      }
      const skipped = await select();
      assert.equal(skipped.status, 'ok');
      assert.equal(skipped.location, 'session');
      assert.equal(skipped.source, 'vault');
      assert.match(skipped.warnings[0], /Symlink or non-regular file.*Using approved/);
    }
  });
}

test('local size cap, remote read failure and export failure are distinguishable', async t => {
  const e = fixture(t);
  e.approve();
  e.db.createSession({ id: 's', title: 'task', projectId: 'p1', projectDomain: 'PERSONAL',
    worktreeEnabled: false, worktreePath: null, worktreeBranch: null });
  const preview = async () => (await e.app.inject(url + '?sessionId=s')).json();
  fs.writeFileSync(e.main, marked);
  fs.truncateSync(e.main, 8 * 1024 * 1024 + 1);
  const local = await e.service.select(e.project);
  assert.equal(local.source, 'unknown');
  assert.equal(local.status, 'local_read_error');
  assert.equal((await preview()).status, 'local_read_error');
  assert.match(local.block, /8 MiB/);
  e.project.type = 'ssh';
  e.remote.exitCode = 255;
  assert.equal((await preview()).status, 'ssh_unreachable');
  e.remote.exitCode = 46;
  assert.equal((await e.service.select(e.project)).status, 'ssh_read_error');
  e.remote.exitCode = 44;
  fs.mkdirSync(e.copy, { recursive: true });
  assert.equal((await e.service.select(e.project)).status, 'export_error');
  assert.equal((await preview()).status, 'export_error');
});

test('SSH pruning is limited to this project and preserves the new snapshot', async t => {
  const e = fixture(t);
  e.project.type = 'ssh';
  e.remote.stdout = '__NIU_DEVNOTES__\0' + marked;
  const dir = path.join(path.dirname(e.copy), 'ssh', e.project.id);
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, 'a'.repeat(20) + '.md');
  const other = path.join(dir, 'manual.md');
  for (const file of [old, other]) {
    fs.writeFileSync(file, 'old');
    fs.utimesSync(file, 1, 1);
  }
  for (let i = 0; i < 35; i++) fs.writeFileSync(path.join(dir, String(i).padStart(20, '0') + '.md'), 'recent');
  const result = await e.service.select(e.project);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(other), true);
  assert.equal(fs.readdirSync(dir).length, 33);
  assert.deepEqual(slices(result.block, e.tree), ['# Summary\none\n', '# Instructions\ntwo\n']);
});

test('GET requires browser or matching session domain and never borrows another project worktree', async t => {
  const e = fixture(t);
  e.approve();
  fs.writeFileSync(e.branch, marked);
  for (const id of ['p1', 'p2', 'pw']) {
    const project = { ...e.project, ...PROJECTS[id] };
    e.projects.set(id, project);
    e.db.createSession({ id, title: id, projectId: id, projectDomain: project.domain,
      worktreeEnabled: true, worktreePath: e.tree, worktreeBranch: 'topic' });
  }
  for (const mode of ['all', 'remote', 'off']) {
    process.env.NIU_PAIRING_MODE = mode;
    assert.equal((await e.app.inject(url)).statusCode, 401);
    for (const id of ['pw', 'missing']) {
      const response = await e.app.inject(url + '?sessionId=' + id);
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().approved, undefined);
    }
    assert.equal((await e.app.inject(url + '?sessionId=p1')).json().source, 'devnotes');
    const sameDomain = (await e.app.inject(url + '?sessionId=p2')).json();
    assert.equal(sameDomain.source, 'vault');
    assert.equal(sameDomain.status, 'ok');
    assert.equal(sameDomain.canApprove, false);
    assert.equal(sameDomain.approved.body, marked);
  }
});
