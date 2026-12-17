import { writeAsset, readAsset } from '../src/vault/assets.js';
/** P2: domains, path safety, migration. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { doc, setup } from './vaultHelpers.js';

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

test('domain comes from the path; anything else is UNASSIGNED', (t) => {
  const e = env(t);
  e.put('WORK/Notes/w.md', doc({ id: 'w', domain: 'PERSONAL' }, 'secret'));
  e.put('loose.md', doc({ id: 'loose', domain: 'PERSONAL' }, 'x'));
  e.vault.reconcile();
  assert.equal(e.vault.detail('w').domain, 'WORK');
  assert.equal(e.vault.detail('loose').domain, 'UNASSIGNED');
  assert.ok(e.logs.some((l) => l.includes('declares domain PERSONAL')));
  assert.deepEqual(e.vault.tree('PERSONAL').notes.map((n) => n.id), ['loose']);
  assert.deepEqual(e.vault.tree('WORK').notes.map((n) => n.id), ['w']);
  assert.deepEqual(e.vault.search('PERSONAL', 'secret'), []);
  assert.deepEqual(e.vault.search('WORK', 'SECRET'), ['w']);
});

test('paths: traversal, symlinks, non-Markdown and dot folders are refused', (t) => {
  const e = env(t);
  fs.writeFileSync(path.join(e.tmp, 'outside.md'), 'outside');
  fs.symlinkSync(path.join(e.tmp, 'outside.md'), path.join(e.vaultDir, 'PERSONAL/link.md'));
  fs.symlinkSync(e.tmp, path.join(e.vaultDir, 'PERSONAL/dirlink'));
  for (const bad of ['../outside.md', '/etc/passwd.md', 'PERSONAL/x.txt', 'PERSONAL\\x.md', 'PERSONAL/.t/x.md', 'PERSONAL/link.md', 'PERSONAL/dirlink/outside.md']) {
    assert.throws(() => e.vault.store.resolve(bad), bad);
    assert.equal(e.vault.ingest(bad), undefined);
  }
  e.put('PERSONAL/x.txt', 'no');
  e.put('PERSONAL/.trash/t.md', 'no');
  e.put('PERSONAL/big.md', 'x'.repeat(1024 * 1024 + 1));
  e.vault.reconcile();
  assert.equal(e.rows().length, 0);
  const make = (folder: string) =>
    e.vault.create({ title: 'T', folder, domain: 'PERSONAL', isProposal: false });
  for (const folder of ['../x', 'a/../../b', '.hidden', 'dirlink']) assert.throws(() => make(folder), folder);
  assert.ok(!e.has('../T.md') && !fs.existsSync(path.join(e.tmp, 't.md')));
});

test('migration moves the old layout once and keeps DB state', (t) => {
  const current = {
    'Proposals/pin-lock.md': doc({ id: 'pin-lock', domain: 'PERSONAL', status: 'approved', version: 2 }, 'pin'),
    'Proposals/file-management.md': doc({ id: 'file-management', status: 'review' }, 'files'),
    'Learnings/job.md': doc({ id: 'job' }, 'declares nothing'),
    'work/lower.md': 'work folder',
    'README.md': 'root',
  };
  const e = env(t, { files: current, init: false });
  const insert = e.db.db.prepare(
    `INSERT INTO vault_notes (id, folder, title, domain, status, version, markdown, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '2026-12-01 00:00:00')`
  );
  insert.run('job', 'Learnings', 'job', 'WORK', 'evergreen', 1, 'declares nothing');
  insert.run('db-only', 'Architecture', 'DB only', 'PERSONAL', 'evergreen', 3, 'from the old API');
  insert.run('file-management', 'Proposals', 'file-management', 'PERSONAL', 'approved', 5, 'files');
  e.vault.init();

  assert.ok(e.has('.migrated-v2'));
  assert.ok(e.has('PERSONAL/Proposals/pin-lock.md') && e.has('PERSONAL/README.md'));
  assert.ok(e.has('WORK/lower.md'));
  assert.ok(e.has('WORK/Learnings/job.md'), 'a DB WORK note never lands in PERSONAL');
  assert.ok(e.has('PERSONAL/Architecture/db-only.md'));
  assert.ok(!e.has('Proposals') && !e.has('README.md'));
  assert.ok(e.logs.some((l) => l.includes('(plan): Proposals/pin-lock.md -> PERSONAL/Proposals/pin-lock.md')));
  assert.equal(e.vault.detail('pin-lock').status, 'review');
  assert.equal(e.vault.detail('pin-lock').version, 2);
  assert.equal(e.vault.detail('job').domain, 'WORK');
  assert.equal(e.vault.detail('db-only').version, 3);
  // Approved only in the DB (the old API never wrote files).
  assert.equal(e.vault.detail('file-management').status, 'approved');
  assert.match(e.read('PERSONAL/Proposals/file-management.md'), /status: "approved"/);
  for (const n of e.rows()) assert.equal(e.vault.revisions(n.id)[0]?.source, 'migration', n.id);

  const snapshot = () => JSON.stringify([e.rows(), e.db.db.prepare('SELECT * FROM vault_note_revisions').all()]);
  const before = snapshot();
  e.vault.init();
  assert.equal(snapshot(), before);
  e.put('Proposals/late.md', 'written to the old place');
  e.vault.init();
  assert.ok(e.has('Proposals/late.md'));
  assert.equal(e.vault.detail('Proposals/late').domain, 'UNASSIGNED');
});

test('rename cannot reuse a live indexed destination before deletion is reconciled', (t) => {
  const e = env(t);
  e.put('PERSONAL/A/x.md', doc({ id: 'a' }, 'source'));
  e.put('PERSONAL/B/x.md', doc({ id: 'b' }, 'destination'));
  e.vault.reconcile();
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/B'), { recursive: true });
  assert.throws(() => e.vault.renameFolder('PERSONAL', 'A', 'B'), { statusCode: 409 });
  e.vault.reconcile();
  e.vault.confirmDeletes('PERSONAL', ['b']);
  e.vault.renameFolder('PERSONAL', 'A', 'B');
  e.vault.reconcile();
  assert.deepEqual(e.rows().map(n => [n.id, n.markdown]), [['a', 'source']]);
});

test('restart after disk move but before SQLite commit recovers headerless identity', (t) => {
  const e = env(t);
  e.put('PERSONAL/A/x.md', '# Text');
  e.vault.reconcile();
  const [old] = e.rows();
  e.vault.moveNote(old.id, 'B');
  // Recreate the durable state after an interrupted transaction.
  e.db.db.prepare('UPDATE vault_notes SET rel_path=?, folder=?, disk_sha=? WHERE id=?')
    .run(old.rel_path, old.folder, old.disk_sha, old.id);
  e.events.length = 0;
  e.vault.init();
  assert.deepEqual(e.rows().map(n => [n.id, n.version]), [[old.id, old.version]]);
  assert.ok(!e.events.some(event => event.type === 'deleted'));
});

test('rename rechecks the destination after patching note headers', (t) => {
  const e = env(t);
  e.put('PERSONAL/A/x.md', '# Text');
  e.vault.reconcile();
  const before = e.read('PERSONAL/A/x.md');
  const parent = path.join(e.vaultDir, 'PERSONAL/Parent');
  fs.mkdirSync(parent);
  const write = e.vault.store.write.bind(e.vault.store);
  e.vault.store.write = (...args) => {
    const result = write(...args);
    if (!fs.lstatSync(parent).isSymbolicLink()) {
      fs.rmdirSync(parent);
      fs.symlinkSync(path.join(e.vaultDir, 'WORK'), parent);
    }
    return result;
  };
  assert.throws(() => e.vault.renameFolder('PERSONAL', 'A', 'Parent/B'), { statusCode: 403 });
  assert.equal(e.read('PERSONAL/A/x.md'), before);
  assert.ok(!e.has('WORK/B'));
});

test('WORK file mode survives header rewrite and move', (t) => {
  const e = env(t);
  e.put('WORK/A/x.md', '# Text');
  fs.chmodSync(path.join(e.vaultDir, 'WORK/A/x.md'), 0o600);
  e.vault.reconcile();
  e.vault.moveNote(e.rows()[0].id, 'Notes');
  assert.equal(fs.statSync(path.join(e.vaultDir, 'WORK/Notes/x.md')).mode & 0o777, 0o600);
});

test('external empty directory changes notify once per changed domain', (t) => {
  const e = env(t);
  e.events.length = 0;
  const a = path.join(e.vaultDir, 'WORK/A');
  const b = path.join(e.vaultDir, 'WORK/B');
  fs.mkdirSync(a);
  e.vault.reconcile();
  fs.renameSync(a, b);
  e.vault.ingestChanged(['WORK/A', 'WORK/B']);
  e.vault.reconcile();
  fs.rmdirSync(b);
  e.vault.reconcile();
  e.vault.reconcile();
  assert.deepEqual(e.events, Array(3).fill({ type: 'folders', domain: 'WORK' }));
});

test('API folder events are not repeated on watcher replay', (t) => {
  const e = env(t);
  e.vault.createFolder('PERSONAL', 'New/Sub');
  e.vault.ingestChanged(['PERSONAL/New']);
  e.vault.reconcile();
  assert.deepEqual(e.events, [{ type: 'folders', domain: 'PERSONAL' }]);
});

test('new WORK labels and cross-domain copies never overwrite the original', t => {
  const e = env(t);
  e.put('WORK/Notes/a.md', doc({ id: 'a' }, 'original'));
  e.vault.reconcile();
  e.put('PERSONAL/Notes/a.md', doc({ id: 'other', domain: 'WORK' }, 'new'));
  e.put('EXTRAS/Notes/copy.md', e.read('WORK/Notes/a.md') + 'copy');
  e.vault.reconcile();
  assert.equal(e.vault.detail('a').markdown, 'original');
  assert.equal(e.vault.detail('other').domain, 'WORK');
  assert.equal(e.rows().length, 3);
  assert.ok(e.rows().every(n => n.domain === 'WORK'));
});

test('WORK-bound requests get 403 for other domains; PERSONAL sessions are unaffected', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerVaultRoutes } = await import('../src/vault/routes.js');
  const { SESSIONS } = await import('./vaultHelpers.js');
  const e = env(t);
  const work = e.vault.create({ title: 'Confidential', folder: '', isProposal: false, domain: 'WORK' });
  const personal = e.vault.create({ title: 'Personal', folder: '', isProposal: false, domain: 'PERSONAL' });
  const loose = doc({ id: 'loose' }, 'x');
  e.put('loose.md', loose);
  e.vault.reconcile();
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  registerVaultRoutes(app, { db: e.db, vault: e.vault, sessionInfo: (id) => SESSIONS[id] });
  t.after(() => app.close());
  const get = async (url: string) => (await app.inject({ method: 'GET', url: '/api/vault' + url })).statusCode;
  for (const other of ['PERSONAL', 'EXTRAS']) {
    assert.equal(await get(`/search?domain=${other}&q=x&sessionId=w1`), 403);
  }
  // Other domains' Wiki is readable from WORK; nothing else of theirs is.
  const tree = async (domain: string) => (await app.inject({ method: 'GET', url: `/api/vault/tree?domain=${domain}&sessionId=w1` })).json();
  assert.deepEqual((await tree('PERSONAL')).notes, []);
  assert.deepEqual((await tree('PERSONAL')).deleted, []);
  const wikiNote = e.vault.create({ title: 'Wiki page', folder: 'Wiki/Learnings', isProposal: false, domain: 'PERSONAL' });
  assert.deepEqual((await tree('PERSONAL')).notes.map((n: { id: string }) => n.id), [wikiNote.id]);
  assert.equal(await get(`/notes/${wikiNote.id}?sessionId=w1`), 200);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/vault/notes/${wikiNote.id}`, payload: { sessionId: 'w1', domain: 'PERSONAL' } })).statusCode, 403);
  assert.equal(await get(`/notes/${personal.id}?sessionId=w1`), 403);
  assert.equal(await get(`/notes/loose?sessionId=w1`), 403); // UNASSIGNED is never WORK's
  assert.equal(await get(`/tree?domain=WORK&sessionId=w1`), 200);
  assert.equal(await get(`/notes/${work.id}?sessionId=w1`), 200);
  // PERSONAL sessions keep their behaviour: own domain and UNASSIGNED readable, WORK refused.
  assert.equal(await get(`/tree?domain=PERSONAL&sessionId=s1`), 200);
  assert.equal(await get(`/notes/loose?sessionId=s1`), 200);
  assert.equal(await get(`/notes/${work.id}?sessionId=s1`), 404);
});

test('tree().deleted carries scope, type and status, and keeps the session guard', (t) => {
  const e = env(t);
  const make = (title: string, extra: { sessionId?: string; isProposal: boolean; domain?: 'PERSONAL' | 'WORK' }) =>
    e.vault.create({ title, folder: '', domain: extra.domain ?? 'PERSONAL', ...extra });
  const trash = (id: string) => {
    const n = e.vault.setStatus(id, 'rejected', 1);
    e.vault.deleteRejected(id, n.domain as 'PERSONAL' | 'WORK', n.version);
  };
  const mine = make('Mine', { sessionId: 's1', isProposal: true });
  const sameProject = make('Same project', { isProposal: true });
  e.db.db.prepare('UPDATE vault_notes SET project_id = ? WHERE id = ?').run('p1', sameProject.id);
  const other = make('Other', { sessionId: 's2', isProposal: true });
  const work = make('Work', { sessionId: 'w1', isProposal: true, domain: 'WORK' });
  for (const n of [mine, sameProject, other, work]) trash(n.id);

  const byTitle = (rows: Array<{ title: string }>) => rows.map((r) => r.title).sort();
  const scoped = e.vault.tree('PERSONAL', 's1').deleted;
  assert.deepEqual(byTitle(scoped), ['Mine', 'Other', 'Same project']);
  const row = (title: string) => scoped.find((r) => r.title === title)!;
  assert.deepEqual([row('Mine').inSession, row('Mine').inProject], [true, true]);
  assert.deepEqual([row('Same project').inSession, row('Same project').inProject], [false, true]);
  assert.deepEqual([row('Other').inSession, row('Other').inProject], [false, false]);
  assert.equal(row('Mine').projectId, 'p1');
  assert.equal(row('Mine').isProposal, true);
  assert.equal(row('Mine').status, 'rejected');
  // Existing fields are untouched.
  assert.equal(typeof row('Mine').relPath, 'string');
  assert.equal(row('Mine').cameBack, false);

  // Without a session nothing is a member of anything, and WORK never leaks into PERSONAL.
  const bare = e.vault.tree('PERSONAL').deleted;
  assert.ok(bare.every((r) => !r.inSession && !r.inProject));
  assert.ok(!bare.some((r) => r.title === 'Work'));
  assert.deepEqual(byTitle(e.vault.tree('WORK', 'w1').deleted), ['Work']);
  assert.deepEqual(e.vault.tree('PERSONAL', 'w1').notes.filter(n => !/\/Wiki\//.test(n.relPath)), []); // WORK sees other domains' Wiki only
  assert.throws(() => e.vault.tree('WORK', 's1'), /Session domain mismatch/);
});
