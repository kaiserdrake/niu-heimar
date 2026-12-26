/** Git sync against a local bare repository and a "laptop" clone of it. Nothing leaves the temp folder. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { HubDatabase } from '../src/db.js';
import { parseNote } from '../src/vault/frontmatter.js';
import { registerVaultRoutes } from '../src/vault/routes.js';
import type { Plan, VaultDisk } from '../src/vault/syncFs.js';
import { loadVaultSyncConfig, syncablePath, VaultGitSync } from '../src/vault/gitSync.js';
import { setup } from './vaultHelpers.js';

const NOTE = 'PERSONAL/Notes/shared.md';
const PLAN = 'PERSONAL/Proposals/plan.md';
const text = (middle = 'middle', end = 'end') => `start\n\none\n\ntwo\n\n${middle}\n\nthree\n\nfour\n\n${end}\n`;

const PLAN_TEXT = '---\nid: plan\ntitle: Plan\nis_proposal: true\nstatus: review\nversion: 1\n---\n\nthe plan\n';

async function env(t: TestContext, files: Record<string, string>, overrides: { settleMinutes?: number } = {}) {
  const e = setup({ files });
  const remote = path.join(e.tmp, 'remote.git');
  const laptop = path.join(e.tmp, 'laptop');
  const gitEnv = {
    PATH: process.env.PATH!, HOME: e.tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'me', GIT_AUTHOR_EMAIL: 'me@example.invalid',
    GIT_COMMITTER_NAME: 'me', GIT_COMMITTER_EMAIL: 'me@example.invalid',
  };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
  git(e.tmp, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  const config = {
    ...loadVaultSyncConfig(path.join(e.tmp, 'none.json')),
    enabled: true, remote, gitDir: path.join(e.tmp, 'state', 'vault.git'), ...overrides,
  };
  const options = { allowLocalRemote: true, fileSettleMs: 0, log: () => {} };
  const sync = new VaultGitSync(e.vault, config, options);
  t.after(async () => {
    await sync.stop();
    e.cleanup();
  });
  const now = async () => {
    const status = await sync.syncNow();
    assert.equal(status.lastError, status.held ? 'Incoming deletes are waiting for confirmation' : null);
    return status;
  };
  await now();
  git(e.tmp, 'clone', '--quiet', remote, laptop);
  const at = (rel: string) => path.join(laptop, rel);
  return {
    ...e, sync, now, git, remote, laptop, config, options,
    disk: (sync as unknown as { disk: VaultDisk }).disk,
    note: (rel: string) => path.join(e.vaultDir, rel),
    reported: () => e.db.db.prepare('SELECT rel_path FROM vault_sync_conflicts').all().map(row => String(row.rel_path)),
    edit: (rel: string, content: string) => {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.writeFileSync(at(rel), content);
    },
    cloned: (rel: string) => fs.readFileSync(at(rel), 'utf8'),
    drop: (rel: string) => fs.rmSync(at(rel), { recursive: true }),
    push: () => {
      git(laptop, 'add', '-A');
      git(laptop, 'commit', '--quiet', '-m', 'laptop');
      git(laptop, 'push', '--quiet', 'origin', 'main');
    },
    pull: () => git(laptop, 'pull', '--quiet', '--no-rebase', 'origin', 'main'),
  };
}

test('both sides merge, conflicts keep our text and a push cannot approve anything', async (t) => {
  const e = await env(t, {
    [NOTE]: text(),
    [PLAN]: '---\nid: plan\ntitle: Plan\nis_proposal: true\nstatus: review\nversion: 1\n---\n\nthe plan\n',
    'PERSONAL/Notes/.hidden.md': 'private',
    'PERSONAL/Notes/.shared.md.swp': 'swap',
  });
  fs.symlinkSync('/etc/hostname', path.join(e.vaultDir, 'PERSONAL/Notes/link.md'));
  await e.now();
  e.pull();
  const tracked = e.git(e.laptop, 'ls-files').split('\n');
  assert.ok(tracked.includes(NOTE) && tracked.includes(PLAN));
  assert.ok(!tracked.some(file => /hidden|swp|link/.test(file)), tracked.join());

  // Different parts of one note.
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.push();
  e.put(NOTE, e.read(NOTE).replace('start', 'start from midgard'));
  await e.now();
  assert.match(e.read(NOTE), /start from midgard[\s\S]*end from laptop/);

  // Hub-owned fields, and a new file that claims a decision.
  e.pull();
  const version = parseNote(e.read(PLAN)).meta.version;
  e.edit(PLAN, e.cloned(PLAN).replace(/status: .*/, 'status: approved').replace(/version: .*/, 'version: 99'));
  e.edit('PERSONAL/Proposals/sneaky.md', '---\nid: sneaky\nis_proposal: true\nstatus: approved\nversion: 7\n---\n\nhi\n');
  e.edit('PERSONAL/Notes/decided.md', '---\nstatus: approved\n---\n\nhi\n');
  e.push();
  await e.now();
  assert.equal(parseNote(e.read(PLAN)).meta.status, 'review');
  assert.equal(parseNote(e.read(PLAN)).meta.version, version);
  assert.equal(parseNote(e.read('PERSONAL/Proposals/sneaky.md')).meta.status, 'review');
  assert.equal(parseNote(e.read('PERSONAL/Notes/decided.md')).meta.status, 'review');
  assert.equal(e.vault.row('plan')!.status, 'review');
  assert.equal(e.vault.row('sneaky')!.status, 'review');
  e.pull();
  assert.match(e.cloned(PLAN), /status: "?review/);

  // The same text on both sides.
  e.edit(NOTE, e.cloned(NOTE).replace('middle', 'laptop middle'));
  e.push();
  e.put(NOTE, e.read(NOTE).replace('middle', 'midgard middle'));
  await e.now();
  assert.match(e.read(NOTE), /midgard middle/);
  assert.doesNotMatch(e.read(NOTE), /laptop middle|^<<<<<<<|^>>>>>>>/m);
  const copy = fs.readdirSync(path.join(e.vaultDir, 'PERSONAL/Notes')).find(name => /^shared\.conflict-/.test(name))!;
  assert.match(e.read(`PERSONAL/Notes/${copy}`), /laptop middle/);
  const reported = () => e.db.db.prepare('SELECT rel_path FROM vault_sync_conflicts').all().map(row => row.rel_path);
  assert.deepEqual(reported(), [NOTE]);
  // Deleting the copy in the clone resolves the conflict, and it does not come back.
  e.pull();
  e.drop(`PERSONAL/Notes/${copy}`);
  e.push();
  const held = (await e.now()).held;
  if (held) await e.sync.confirmDeletes(held.token);
  assert.equal(e.has(`PERSONAL/Notes/${copy}`), false);
  assert.deepEqual(reported(), []);
  await e.now();
  e.pull();
  assert.equal(fs.existsSync(path.join(e.laptop, `PERSONAL/Notes/${copy}`)), false);
});

test('edit against delete keeps the edit, and unsafe incoming paths stay out of the vault', async (t) => {
  const files: Record<string, string> = { [NOTE]: text(), 'PERSONAL/Notes/other.md': 'other\n' };
  for (let i = 0; i < 10; i++) files[`PERSONAL/Notes/keep-${i}.md`] = `keep ${i}\n`;
  const e = await env(t, files);
  e.drop(NOTE);
  e.edit('PERSONAL/.obsidian/app.md', 'dot');
  e.edit('README.md', 'outside the domains');
  fs.symlinkSync('/etc/hostname', path.join(e.laptop, 'PERSONAL/Notes/evil.md'));
  e.push();
  e.put(NOTE, e.read(NOTE).replace('middle', 'still wanted'));
  await e.now();
  assert.match(e.read(NOTE), /still wanted/);
  for (const rel of ['PERSONAL/.obsidian', 'README.md', 'PERSONAL/Notes/evil.md']) assert.equal(e.has(rel), false, rel);
  // What is not mirrored stays in the repository.
  e.put('PERSONAL/Notes/later.md', 'later\n');
  await e.now();
  e.pull();
  assert.equal(e.cloned('README.md'), 'outside the domains');
  assert.ok(fs.lstatSync(path.join(e.laptop, 'PERSONAL/Notes/evil.md')).isSymbolicLink());
  assert.match(e.cloned(NOTE), /still wanted/);
});

test('a rename in a clone keeps the note', async (t) => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 10; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  const id = e.rows().find(row => row.rel_path === 'PERSONAL/Notes/n0.md')!.id;
  e.pull();
  e.git(e.laptop, 'mv', 'PERSONAL/Notes/n0.md', 'PERSONAL/Notes/renamed.md');
  e.push();
  await e.now();
  assert.equal(e.has('PERSONAL/Notes/n0.md'), false);
  assert.equal(e.vault.row(id)!.rel_path, 'PERSONAL/Notes/renamed.md');
  assert.equal(e.vault.row(id)!.deleted_at, null);
});

test('many local moves are pushed without being held as deletes', async (t) => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 8; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  const target = 'PERSONAL/Wiki/Projects/p/notes';
  for (let i = 0; i < 8; i++) assert.equal(e.vault.moveNote(e.rows().find(row => row.rel_path === `PERSONAL/Notes/n${i}.md`)!.id,
    'Wiki/Projects/p/notes').relPath, `${target}/n${i}.md`);
  assert.equal((await e.now()).held, null);
  e.pull();
  const tracked = e.git(e.laptop, 'ls-files').split('\n').filter(Boolean);
  assert.equal(tracked.filter(file => file.startsWith(target + '/')).length, 8);
  assert.ok(!tracked.some(file => file.startsWith('PERSONAL/Notes/')), tracked.join());
});

test('a git folder that vault sync did not make is left alone', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  const other = path.join(e.tmp, 'other.git');
  e.git(e.tmp, 'init', '--quiet', '--bare', other);
  const before = fs.readFileSync(path.join(other, 'config'), 'utf8');
  const sync = new VaultGitSync(e.vault, {
    ...loadVaultSyncConfig(path.join(e.tmp, 'none.json')), enabled: true, remote: e.remote, gitDir: other,
  }, { allowLocalRemote: true, log: () => {} });
  assert.match((await sync.syncNow()).lastError!, /not made by vault sync/);
  assert.equal(fs.readFileSync(path.join(other, 'config'), 'utf8'), before);
});

test('many incoming deletes wait for confirmation and then go to the trash', async (t) => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 40; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  const gone = Array.from({ length: 6 }, (_, i) => `PERSONAL/Notes/n${i}.md`);
  gone.forEach(e.drop);
  e.push();
  const status = await e.now();
  assert.deepEqual(status.held?.paths, gone);
  assert.ok(gone.every(rel => e.has(rel)), 'nothing was deleted');
  await assert.rejects(e.sync.confirmDeletes('wrong'), /changed/);
  const after = await e.sync.confirmDeletes(status.held!.token);
  assert.equal(after.lastError, null);
  assert.equal(after.held, null);
  assert.ok(gone.every(rel => !e.has(rel)));
  const trashed = e.db.db.prepare('SELECT trash_path FROM vault_notes WHERE deleted_at IS NOT NULL').all();
  assert.equal(trashed.filter(row => e.has(String(row.trash_path))).length, 6);
});

test('a file that changes while the sync runs is not overwritten', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.push();
  const internals = e.sync as unknown as { apply(...args: unknown[]): void };
  const apply = internals.apply.bind(e.sync);
  let raced = false;
  internals.apply = (...args) => {
    if (!raced) e.put(NOTE, e.read(NOTE).replace('start', 'typed during the sync'));
    raced = true;
    apply(...args);
  };
  await e.now();
  assert.match(e.read(NOTE), /typed during the sync[\s\S]*end from laptop/);
});

test('only plain paths below the three domains are mirrored', () => {
  for (const rel of ['PERSONAL/a.md', 'WORK/x/Assets/p.png', 'EXTRAS/b c.md']) assert.ok(syncablePath(rel), rel);
  for (const rel of ['a.md', 'personal/a.md', 'PERSONAL/../a.md', 'PERSONAL/.git/config', 'PERSONAL/.trash/a.md',
    'PERSONAL/a.md.swp', 'PERSONAL/a.md~', 'PERSONAL//a.md', 'PERSONAL/a\\b.md', '/PERSONAL/a.md']) {
    assert.equal(syncablePath(rel), false, rel);
  }
});

test('only an ssh or https address on another machine is a remote, and a rejected one is never shown', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  const attempt = async (remote: string, allowLocalRemote = false) => {
    const sync = new VaultGitSync(e.vault, { ...e.config, remote }, { allowLocalRemote, log: () => {} });
    return sync.syncNow();
  };
  assert.match((await attempt(e.remote)).lastError!, /must be an ssh or https address/);
  const inside = path.join(e.vaultDir, 'PERSONAL', 'repo.git');
  e.git(e.tmp, 'init', '--quiet', '--bare', inside);
  assert.match((await attempt(inside, true)).lastError!, /inside the vault/);
  assert.match((await attempt('git@localhost:repo.git')).lastError!, /on this machine/);
  assert.match((await attempt('git@github.com/owner/repo.git')).lastError!, /must be an ssh or https address/);
  const secret = 'ghp_' + 'a'.repeat(36);
  for (const enabled of [true, false]) {
    const sync = new VaultGitSync(e.vault, { ...e.config, enabled, remote: `https://me:${secret}@github.com/o/r.git` },
      { log: () => {} });
    assert.doesNotMatch(JSON.stringify(await sync.syncNow()), new RegExp(secret));
  }
  const good = new VaultGitSync(e.vault, { ...e.config, enabled: false, remote: 'git@github.com:owner/repo.git' });
  assert.equal(good.status().remote, 'git@github.com:owner/repo.git');
  const file = path.join(e.tmp, 'broken.json');
  fs.writeFileSync(file, `{"remote": https://${secret}@github.com}`);
  assert.throws(() => loadVaultSyncConfig(file), (err: Error) => !err.message.includes('ghp_'));
});

test('a folder swapped for a symlink mid-sync cannot take a write outside the vault', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.push();
  const folder = e.note('PERSONAL/Notes');
  const outside = path.join(e.tmp, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'shared.md'), 'not part of the vault\n');
  const execute = e.disk.execute.bind(e.disk);
  e.disk.execute = (plan: Plan) => {
    e.disk.execute = execute;
    fs.renameSync(folder, `${folder}.real`);
    fs.symlinkSync(outside, folder);
    execute(plan);
  };
  assert.ok((await e.sync.syncNow()).lastError);
  assert.deepEqual(fs.readdirSync(outside), ['shared.md']);
  assert.equal(fs.readFileSync(path.join(outside, 'shared.md'), 'utf8'), 'not part of the vault\n');
  assert.equal(e.disk.read(NOTE), 'skip', 'nothing is read through the link either');
  fs.unlinkSync(folder);
  fs.renameSync(`${folder}.real`, folder);
  await e.now();
  assert.match(e.read(NOTE), /end from laptop/);
});

test('a save that lands between the check and the replace is kept, and so is a late write', async (t) => {
  const e = await env(t, { [NOTE]: text(), 'PERSONAL/Notes/Assets/pic.png': 'old picture' });
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.push();
  const execute = e.disk.execute.bind(e.disk);
  e.disk.execute = (plan: Plan) => {
    e.disk.execute = execute;
    // An editor saving by rename, after the preflight has passed.
    const saved = e.note('PERSONAL/Notes/.save');
    fs.writeFileSync(saved, e.read(NOTE).replace('start', 'saved in the gap'));
    fs.renameSync(saved, e.note(NOTE));
    execute(plan);
  };
  await e.now();
  assert.match(e.read(NOTE), /saved in the gap[\s\S]*end from laptop/);

  // A program that opened the file before the sync and writes to it afterwards.
  e.pull();
  const fd = fs.openSync(e.note(NOTE), 'r+');
  t.after(() => fs.closeSync(fd));
  e.edit(NOTE, e.cloned(NOTE).replace('three', 'three from laptop'));
  e.push();
  await e.now();
  fs.ftruncateSync(fd);
  fs.writeSync(fd, 'written late\n', 0);
  await e.now();
  const copy = fs.readdirSync(e.note('PERSONAL/Notes')).find(name => name.startsWith('shared.conflict-late-'))!;
  assert.equal(parseNote(e.read(`PERSONAL/Notes/${copy}`)).body, 'written late');
  assert.match(e.read(NOTE), /three from laptop/);
  assert.deepEqual(e.reported(), [NOTE]);
});

test('a save that lands just before an incoming delete keeps the file', async (t) => {
  const picture = 'PERSONAL/Notes/Assets/pic.png';
  const files: Record<string, string> = { [picture]: 'old picture' };
  for (let i = 0; i < 10; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  const note = 'PERSONAL/Notes/n0.md';
  e.pull();
  e.drop(note);
  e.drop(picture);
  e.push();
  const execute = e.disk.execute.bind(e.disk);
  e.disk.execute = (plan: Plan) => {
    e.disk.execute = execute;
    e.put(note, e.read(note) + 'typed in the gap\n');
    e.put(picture, 'new picture');
    execute(plan);
  };
  await e.now();
  assert.match(e.read(note), /typed in the gap/);
  assert.equal(e.read(picture), 'new picture');
  assert.equal(e.git(e.remote, 'show', `main:${picture}`), 'new picture');
});

test('a pull that fails half way is undone, at once or after a restart', async (t) => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 10; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  const from = 'PERSONAL/Notes/n0.md';
  const to = 'PERSONAL/Notes/renamed.md';
  const id = e.rows().find(row => row.rel_path === from)!.id;
  const original = e.read(from);
  e.pull();
  e.git(e.laptop, 'mv', from, to);
  e.push();
  const link = e.disk.link.bind(e.disk);
  e.disk.link = (source: string, target: string) => {
    if (target === to) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    link(source, target);
  };
  assert.match((await e.sync.syncNow()).lastError!, /no space/);
  assert.equal(e.read(from), original);
  assert.equal(e.has(to), false);
  e.vault.reconcile();
  assert.equal(e.vault.row(id)!.rel_path, from);
  assert.equal(e.vault.row(id)!.deleted_at, null);
  e.disk.link = link;

  // The hub dies after the files moved and before the branch did.
  const execute = e.disk.execute.bind(e.disk);
  const rollback = e.disk.rollback.bind(e.disk);
  e.disk.execute = (plan: Plan) => {
    execute(plan);
    throw new Error('killed');
  };
  e.disk.rollback = () => { throw new Error('killed'); };
  assert.match((await e.sync.syncNow()).lastError!, /killed/);
  assert.equal(e.has(from), false);
  e.disk.execute = execute;
  e.disk.rollback = rollback;
  new VaultGitSync(e.vault, e.config, e.options).recover();
  assert.equal(e.read(from), original);
  assert.equal(e.has(to), false);
  await e.now();
  assert.equal(e.vault.row(id)!.rel_path, to);
});

test('only a paired browser can confirm held deletes while pairing is on', async (t) => {
  const e = setup();
  const app = Fastify();
  const mode = process.env.NIU_PAIRING_MODE;
  t.after(async () => {
    if (mode === undefined) delete process.env.NIU_PAIRING_MODE;
    else process.env.NIU_PAIRING_MODE = mode;
    await app.close();
    e.cleanup();
  });
  let confirmed = 0;
  registerVaultRoutes(app, {
    db: e.db,
    vault: e.vault,
    sessionInfo: () => undefined,
    sync: { confirmDeletes: async () => { confirmed++; return {}; } } as unknown as VaultGitSync,
  });
  fs.writeFileSync(path.join(e.tmp, 'state', 'pairing.json'), JSON.stringify({
    codes: [], failedAttempts: 0, lockoutUntil: null,
    clients: [{ id: 'c', label: 'b', tokenHash: crypto.createHash('sha256').update('tok').digest('hex'),
      createdAt: 1, lastSeenAt: 1 }],
  }));
  const confirm = (headers: Record<string, string> = {}) => app.inject({
    method: 'POST', url: '/api/vault/sync/confirm-deletes', headers, payload: { token: 'x' },
  });
  for (const pairing of ['all', 'remote']) {
    process.env.NIU_PAIRING_MODE = pairing;
    assert.equal((await confirm()).statusCode, 401);
    assert.equal((await confirm({ authorization: 'Bearer tok' })).statusCode, 401);
  }
  assert.equal(confirmed, 0);
  assert.equal((await confirm({ cookie: 'niu_pair=tok' })).statusCode, 200);
  process.env.NIU_PAIRING_MODE = 'off';
  assert.equal((await confirm()).statusCode, 200);
});

test('an approval never travels with text that was not approved', async (t) => {
  const e = await env(t, { [PLAN]: PLAN_TEXT });
  const published = () => e.git(e.remote, 'show', `main:${PLAN}`);
  const approve = async () => {
    e.vault.setStatus('plan', 'approved', e.vault.row('plan')!.version);
    await e.now();
    assert.match(published(), /status: "?approved/);
    e.pull();
  };
  await approve();
  e.edit(PLAN, e.cloned(PLAN).replace('the plan', 'a different plan'));
  e.push();
  await e.now();
  assert.match(published(), /a different plan/);
  assert.match(published(), /status: "?review/);

  // A local edit the hub has not read yet is held back.
  await approve();
  const reconcile = e.vault.reconcile.bind(e.vault);
  e.vault.reconcile = () => {};
  e.put(PLAN, e.read(PLAN).replace('a different plan', 'a third plan'));
  await e.now();
  assert.doesNotMatch(published(), /a third plan/);
  e.vault.reconcile = reconcile;
  await e.now();
  assert.match(published(), /a third plan/);
  assert.match(published(), /status: "?review/);
});

test('a broken incoming header costs no line of the text', async (t) => {
  const body = '```yaml\nstatus: pending\nversion: 2\n```\nupdated_at: by hand\n';
  const e = await env(t, { [NOTE]: `---\nid: shared\ntitle: Shared\n---\n\n${body}` });
  e.edit(NOTE, `---\nid: shared\nstatus: approved\ntitle: a\ntitle: b\n---\n\n${body}more\n`);
  e.push();
  await e.now();
  assert.ok(e.read(NOTE).endsWith(`---\n\n${body}more\n`), e.read(NOTE));
  assert.doesNotMatch(e.read(NOTE), /status: approved/);
});

test('an edit that keeps size and mtime is still pushed', async (t) => {
  const e = await env(t, { [NOTE]: text() }, { settleMinutes: 0 });
  const tick = () => (e.sync as unknown as { run(force: boolean): Promise<void> }).run(false);
  await tick();
  const before = fs.statSync(e.note(NOTE));
  fs.writeFileSync(e.note(NOTE), e.read(NOTE).replace('middle', 'muddle'));
  fs.utimesSync(e.note(NOTE), before.atime, before.mtime);
  await tick();
  assert.match(e.git(e.remote, 'show', `main:${NOTE}`), /muddle/);
});

test('a file can take the place of an empty folder, or of one whose files are all going', async (t) => {
  const files: Record<string, string> = { [NOTE]: text(), 'PERSONAL/Notes/box/deep/a.txt': 'a' };
  const e = await env(t, files);
  fs.mkdirSync(e.note('PERSONAL/Notes/empty.png'));
  e.pull();
  e.drop('PERSONAL/Notes/box');
  e.edit('PERSONAL/Notes/box', 'now a file');
  e.edit('PERSONAL/Notes/empty.png', 'picture');
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.git(e.laptop, 'add', '-A');
  e.push();
  await e.now();
  assert.equal(e.read('PERSONAL/Notes/box'), 'now a file');
  assert.equal(e.read('PERSONAL/Notes/empty.png'), 'picture');
  assert.match(e.read(NOTE), /end from laptop/);
});

test('a conflict report left by LiveSync ends when its copy is gone', (t) => {
  const e = setup({ files: { [NOTE]: text() } });
  t.after(e.cleanup);
  const copy = 'PERSONAL/Notes/shared.sync-conflict-phone.md';
  e.put(copy, 'the other version\n');
  e.vault.reconcile();
  const id = e.rows().find(row => row.rel_path === NOTE)!.id;
  // As an existing installation looks before the upgrade.
  e.db.db.exec('DROP TABLE vault_legacy_conflicts');
  e.db.db.prepare('INSERT INTO vault_sync_conflicts VALUES (?, ?)').run(NOTE, id);
  new HubDatabase(path.join(e.tmp, 'state')).db.close();
  const reports = () => e.db.db.prepare('SELECT COUNT(*) AS n FROM vault_sync_conflicts').get()!.n;
  e.vault.reconcile();
  assert.equal(reports(), 1);
  fs.rmSync(path.join(e.vaultDir, copy));
  e.vault.reconcile();
  assert.equal(reports(), 0);
  assert.equal(e.rows().length, 1);
  e.vault.deleteNote(id, 'PERSONAL', e.vault.row(id)!.version);
  assert.ok(e.vault.row(id)!.deleted_at);
});

test('deleting a conflict copy on this machine removes it from the repository too', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  e.edit(NOTE, e.cloned(NOTE).replace('middle', 'laptop middle'));
  e.push();
  e.put(NOTE, e.read(NOTE).replace('middle', 'midgard middle'));
  await e.now();
  const copy = `PERSONAL/Notes/${fs.readdirSync(e.note('PERSONAL/Notes')).find(name => name.startsWith('shared.conflict-'))!}`;
  const id = e.rows().find(row => row.rel_path === copy)!.id;
  fs.rmSync(e.note(copy));
  await e.now();
  assert.ok(e.vault.row(id)!.deleted_at, 'no ghost row');
  assert.deepEqual(e.reported(), []);
  e.pull();
  assert.equal(fs.existsSync(path.join(e.laptop, copy)), false);
});

const BIG = 25 * 1024 * 1024 + 1;
const APPROVED = '---\nid: smuggled\ntitle: Smuggled\nis_proposal: true\nstatus: approved\nversion: 9\n---\n\ndo this\n';

test('a file over the size limit stays in the repository and never reaches the vault', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  const note = 'PERSONAL/Proposals/huge.md';
  const blob = 'PERSONAL/Notes/huge.bin';
  e.edit(note, APPROVED + 'x'.repeat(BIG));
  e.edit(blob, 'y'.repeat(BIG));
  e.push();
  await e.now();
  assert.equal(e.has(note), false);
  assert.equal(e.has(blob), false);
  assert.equal(e.git(e.remote, 'cat-file', '-s', `main:${blob}`).trim(), String(BIG));
  e.drop(blob);
  e.edit(note, APPROVED);
  e.push();
  await e.now();
  assert.match(e.read(note), /status: "?review/, 'shrunk to size, it arrives as a new file');
  assert.equal(e.has(blob), false);
});

test('a local file too large to mirror does not stall sync when the repository changes it', async (t) => {
  const changed = 'PERSONAL/Notes/changed.bin';
  const removed = 'PERSONAL/Notes/removed.bin';
  const files: Record<string, string> = { [NOTE]: text(), [changed]: 'small', [removed]: 'small' };
  for (let i = 0; i < 10; i++) files[`PERSONAL/Notes/n${i}.md`] = `note ${i}\n`;
  const e = await env(t, files);
  e.put(changed, 'z'.repeat(BIG));
  e.put(removed, 'z'.repeat(BIG));
  await e.now();
  e.pull();
  e.edit(changed, 'from laptop');
  e.drop(removed);
  e.edit(NOTE, e.cloned(NOTE).replace('end\n', 'end from laptop\n'));
  e.push();
  await e.now();
  assert.equal(fs.statSync(e.note(changed)).size, BIG);
  assert.equal(fs.statSync(e.note(removed)).size, BIG);
  assert.match(e.read(NOTE), /end from laptop/);
});

test('moving a file the vault never held into it does not bring a decision along', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  const sources = ['README.md', 'PERSONAL/.hidden.md', 'PERSONAL/Notes/draft.txt'];
  sources.forEach((source, i) => e.edit(source, APPROVED.replace('smuggled', `s${i}`)));
  e.push();
  await e.now();
  e.pull();
  fs.mkdirSync(path.join(e.laptop, 'PERSONAL/Proposals'), { recursive: true });
  sources.forEach((source, i) => e.git(e.laptop, 'mv', source, `PERSONAL/Proposals/p${i}.md`));
  e.push();
  await e.now();
  sources.forEach((_, i) => {
    const rel = `PERSONAL/Proposals/p${i}.md`;
    assert.match(e.read(rel), /status: "?review/);
    // What the sync itself published, before the hub's indexer has its say.
    const published = e.git(e.remote, 'show', `main:${rel}`);
    assert.match(published, /status: "?review/);
    assert.doesNotMatch(published, /version: 9/);
  });
});

test('a file on one side and a folder on the other keeps ours and sets theirs aside', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  e.edit('PERSONAL/Notes/a', 'laptop file');
  e.edit('PERSONAL/Notes/b/inner.txt', 'laptop folder');
  e.push();
  e.put('PERSONAL/Notes/a/inner.txt', 'midgard folder');
  e.put('PERSONAL/Notes/b', 'midgard file');
  await e.now();
  e.pull();
  const names = fs.readdirSync(e.note('PERSONAL/Notes'));
  const listed = e.git(e.remote, 'ls-tree', '-r', '--name-only', 'main');
  assert.doesNotMatch(listed + names.join(), /~/);
  assert.equal(e.read('PERSONAL/Notes/a/inner.txt'), 'midgard folder');
  assert.equal(e.read('PERSONAL/Notes/b'), 'midgard file');
  const folder = names.find(name => name.startsWith('a.conflict-'))!;
  const file = names.find(name => name.startsWith('b.conflict-'))!;
  assert.equal(e.read(`PERSONAL/Notes/${folder}`), 'laptop file');
  assert.equal(e.read(`PERSONAL/Notes/${file}/inner.txt`), 'laptop folder');
});

test('a failed pull that turns a file into a folder puts the file back', async (t) => {
  const e = await env(t, { [NOTE]: text(), 'PERSONAL/Notes/box': 'a file' });
  e.pull();
  e.drop('PERSONAL/Notes/box');
  e.edit('PERSONAL/Notes/box/inner.txt', 'now a folder');
  e.edit('PERSONAL/Notes/last.txt', 'last');
  e.push();
  const link = e.disk.link.bind(e.disk);
  e.disk.link = (source: string, target: string) => {
    if (target.endsWith('last.txt')) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    link(source, target);
  };
  assert.match((await e.sync.syncNow()).lastError!, /no space/);
  assert.equal(e.read('PERSONAL/Notes/box'), 'a file');
  e.disk.link = link;
  await e.now();
  assert.equal(e.read('PERSONAL/Notes/box/inner.txt'), 'now a folder');
});

test('a conflict copy of a long name is written and can be resolved', async (t) => {
  const long = `PERSONAL/Notes/${'é'.repeat(120)}.md`;
  const e = await env(t, { [long]: text() });
  e.edit(long, e.cloned(long).replace('middle', 'laptop middle'));
  e.push();
  e.put(long, e.read(long).replace('middle', 'midgard middle'));
  await e.now();
  const copy = fs.readdirSync(e.note('PERSONAL/Notes')).find(name => name.includes('.conflict-'))!;
  assert.ok(copy, 'the other version is in the vault');
  assert.ok(Buffer.byteLength(copy) <= 255);
  fs.rmSync(e.note(`PERSONAL/Notes/${copy}`));
  await e.now();
  assert.deepEqual(e.reported(), []);
});

test('every copy must go to resolve a conflict, also while offline or turned off', async (t) => {
  const e = await env(t, { [NOTE]: text() });
  const copies = () => fs.readdirSync(e.note('PERSONAL/Notes')).filter(name => name.includes('.conflict-'))
    .map(name => e.note(`PERSONAL/Notes/${name}`));
  const clash = async (word: string) => {
    e.pull();
    e.edit(NOTE, e.cloned(NOTE).replace(/^.*middle.*$/m, `laptop ${word} middle`));
    e.push();
    e.put(NOTE, e.read(NOTE).replace(/^.*middle.*$/m, `midgard ${word} middle`));
    await e.now();
  };
  await clash('first');
  await clash('second');
  assert.equal(copies().length, 2);
  fs.rmSync(copies()[0]);
  await e.now();
  assert.deepEqual(e.reported(), [NOTE]);

  fs.renameSync(e.remote, `${e.remote}.away`);
  fs.rmSync(copies()[0]);
  assert.ok((await e.sync.syncNow()).lastError);
  assert.deepEqual(e.reported(), []);
  fs.renameSync(`${e.remote}.away`, e.remote);

  await clash('third');
  const off = new VaultGitSync(e.vault, { ...e.config, enabled: false }, e.options);
  fs.rmSync(copies()[0]);
  off.start();
  await off.stop();
  assert.deepEqual(e.reported(), []);
});

test('another repository gets the vault as it is now, without the earlier history', async (t) => {
  const e = await env(t, { [NOTE]: text(), 'PERSONAL/Notes/old.md': 'deleted later\n' });
  fs.rmSync(e.note('PERSONAL/Notes/old.md'));
  await e.now();
  const next = path.join(e.tmp, 'next.git');
  e.git(e.tmp, 'init', '--quiet', '--bare', '--initial-branch=main', next);
  await e.sync.reconfigure({ ...e.config, remote: next });
  await e.now();
  assert.equal(e.git(next, 'rev-list', '--count', 'main').trim(), '1');
  assert.equal(e.git(next, 'log', '--all', '--format=%H', '--', 'PERSONAL/Notes/old.md').trim(), '');
});
