/** P2: domains, CouchDB allowlist, path safety, migration. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { CouchVaultSync } from '../src/couchdb.js';
import { doc, setup } from './vaultHelpers.js';

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

/** An in-memory CouchDB behind a mocked fetch. Records every request. */
function fakeCouch(t: TestContext, docs: Record<string, Record<string, unknown>> = {}) {
  const sent: Array<{ method: string; url: string; body: string }> = [];
  let rev = 0;
  const original = globalThis.fetch;
  t.after(() => void (globalThis.fetch = original));
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    sent.push({ method, url, body: String(init.body ?? '') });
    const id = decodeURIComponent(url.split('/vault/')[1]?.split('?')[0] ?? '');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (method === 'HEAD') return new Response(null, { status: 200 });
    if (id === '_all_docs') return json({ rows: Object.values(docs).map((d) => ({ id: d._id, doc: d })) });
    if (method === 'DELETE') {
      delete docs[id];
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init.body));
      if (docs[id] && docs[id]._rev !== body._rev) return json({ error: 'conflict' }, 409);
      docs[id] = { ...body, _rev: `${++rev}-x` };
      return json({ ok: true, rev: docs[id]._rev });
    }
    return docs[id] ? json(docs[id]) : json({}, 404);
  }) as typeof fetch;
  const sync = (e: ReturnType<typeof setup>, pushExtras = false) =>
    new CouchVaultSync(e.db, e.vault, { url: 'http://couch.test', dbName: 'vault', intervalMs: 0, pushExtras });
  return { docs, sent, sync, puts: () => sent.filter((r) => r.method === 'PUT') };
}

const remote = (id: string, extra: Record<string, unknown>) => ({
  _id: id,
  _rev: '9-r',
  type: 'vault_note',
  folder: 'Notes',
  title: id,
  domain: 'PERSONAL',
  markdown: 'remote',
  updated_at: '2027-01-01T00:00:00Z',
  ...extra,
});

test('domain comes from the path; anything else is UNASSIGNED', (t) => {
  const e = env(t);
  e.put('WORK/Notes/w.md', doc({ id: 'w', domain: 'PERSONAL' }, 'secret'));
  e.put('loose.md', doc({ id: 'loose', domain: 'PERSONAL' }, 'x'));
  e.vault.reconcile();
  assert.equal(e.vault.detail('w').domain, 'WORK');
  assert.equal(e.vault.detail('loose').domain, 'UNASSIGNED');
  assert.ok(e.logs.some((l) => l.includes('declares domain PERSONAL')));
  assert.deepEqual(e.vault.tree('PERSONAL').all.map((n) => n.id), ['loose']);
  assert.deepEqual(e.vault.tree('WORK').all.map((n) => n.id), ['w']);
  assert.deepEqual(e.vault.search('PERSONAL', 'secret'), []);
  assert.deepEqual(e.vault.search('WORK', 'SECRET'), ['w']);
});

test('WORK and unsorted notes are never sent to CouchDB; EXTRAS only when opted in', async (t) => {
  const e = env(t, {
    files: {
      'PERSONAL/Notes/p.md': doc({ id: 'p' }, 'personal-text'),
      'WORK/Notes/w.md': doc({ id: 'w' }, 'work-secret'),
      'EXTRAS/Notes/x.md': doc({ id: 'x' }, 'extras-text'),
    },
  });
  e.put('loose.md', doc({ id: 'loose' }, 'loose-text'));
  e.vault.reconcile();
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  await sync.syncAll();
  for (const id of ['p', 'w', 'x', 'loose']) await sync.pushNote(id);
  assert.deepEqual(Object.keys(couch.docs), ['p']);
  assert.ok(!couch.sent.some((r) => /work-secret|loose-text|extras-text/.test(r.body) || /\/(w|x|loose)$/.test(r.url)));
  assert.equal(couch.puts().length, 1, 'an unchanged note is not pushed again');

  await couch.sync(e, true).syncAll();
  assert.deepEqual(Object.keys(couch.docs).sort(), ['p', 'x']);
});

test('pulled WORK documents are rejected, also when they target a WORK note', async (t) => {
  const e = env(t, { files: { 'WORK/Notes/w.md': doc({ id: 'w' }, 'local work') } });
  const couch = fakeCouch(t, {
    evil: remote('evil', { domain: 'WORK' }),
    w: remote('w', { domain: 'PERSONAL', markdown: 'overwrite' }),
    ok: remote('ok', {}),
  });
  const result = await couch.sync(e).syncAll();
  assert.equal(result.pulled, 1);
  assert.equal(e.db.getVaultNote('evil'), undefined);
  assert.equal(e.vault.detail('w').markdown, 'local work');
  assert.equal(couch.puts().length, 0);
  assert.equal(e.vault.detail('ok').relPath, 'PERSONAL/Notes/ok.md');
  assert.match(e.read('PERSONAL/Notes/ok.md'), /remote/);
  assert.equal(e.vault.revisions('ok')[0].source, 'couch');
});

test('both sides changed: local is kept, remote goes to a conflict copy', async (t) => {
  const e = env(t, { files: { 'PERSONAL/Notes/c.md': doc({ id: 'c', title: 'C' }, 'base') } });
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  await sync.syncAll();
  e.vault.save('c', 1, 'local edit');
  couch.docs.c = remote('c', { title: 'C', markdown: 'remote edit', updated_at: '2026-01-01T00:00:00Z' });
  await sync.syncAll();
  assert.equal(e.vault.detail('c').markdown, 'local edit');
  assert.equal(e.vault.detail('c').conflict, true);
  assert.equal(couch.docs.c.markdown, 'local edit');
  const copy = e.rows().find((n) => n.rel_path!.includes('.conflict-'))!;
  assert.equal(copy.markdown, 'remote edit');
  assert.equal(couch.docs[copy.id], undefined);
});

test('deleted or moved-to-WORK notes are tombstoned and not pulled back', async (t) => {
  const e = env(t, {
    files: {
      'PERSONAL/Notes/d.md': doc({ id: 'd' }, 'bye'),
      'PERSONAL/Notes/m.md': doc({ id: 'm' }, 'moving'),
    },
  });
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  await sync.syncAll();
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/Notes/d.md'));
  e.put('WORK/Notes/m.md', e.read('PERSONAL/Notes/m.md'));
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/Notes/m.md'));
  e.vault.ingestChanged(['PERSONAL/Notes/d.md', 'PERSONAL/Notes/m.md', 'WORK/Notes/m.md']);
  await sync.syncAll();
  await sync.syncAll();
  assert.deepEqual(Object.keys(couch.docs), []);
  assert.deepEqual(e.rows().map((n) => [n.id, n.domain]), [['WORK/Notes/m', 'WORK']]);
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
    `INSERT INTO vault_notes (id, folder, title, domain, status, version, markdown, couch_rev, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-12-01 00:00:00')`
  );
  insert.run('job', 'Learnings', 'job', 'WORK', 'evergreen', 1, 'declares nothing', null);
  insert.run('db-only', 'Architecture', 'DB only', 'PERSONAL', 'evergreen', 3, 'from the old API', '1-a');
  insert.run('file-management', 'Proposals', 'file-management', 'PERSONAL', 'approved', 5, 'files', null);
  e.vault.init();

  assert.ok(e.has('.migrated-v2'));
  assert.ok(e.has('PERSONAL/Proposals/pin-lock.md') && e.has('PERSONAL/README.md'));
  assert.ok(e.has('WORK/lower.md'));
  assert.ok(e.has('WORK/Learnings/job.md'), 'a DB WORK note never lands in PERSONAL');
  assert.ok(e.has('PERSONAL/Architecture/db-only.md'));
  assert.ok(!e.has('Proposals') && !e.has('README.md'));
  assert.ok(e.logs.some((l) => l.includes('(plan): Proposals/pin-lock.md -> PERSONAL/Proposals/pin-lock.md')));
  assert.equal(e.vault.detail('pin-lock').status, 'approved');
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
