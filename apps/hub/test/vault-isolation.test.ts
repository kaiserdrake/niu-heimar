import { writeAsset, readAsset } from '../src/vault/assets.js';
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
  assert.deepEqual(e.vault.tree('PERSONAL').notes.map((n) => n.id), ['loose']);
  assert.deepEqual(e.vault.tree('WORK').notes.map((n) => n.id), ['w']);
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

test('rename cannot reuse a live indexed destination before deletion is reconciled', (t) => {
  const e = env(t);
  e.put('PERSONAL/A/x.md', doc({ id: 'a' }, 'source'));
  e.put('PERSONAL/B/x.md', doc({ id: 'b' }, 'destination'));
  e.vault.reconcile();
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/B'), { recursive: true });
  assert.throws(() => e.vault.renameFolder('PERSONAL', 'A', 'B'), { statusCode: 409 });
  e.vault.reconcile();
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
  assert.equal(e.read('PERSONAL/A/x.md'), '# Text');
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

for (const edit of [false, true]) {
  test(`Couch pull follows folder moves (body edit: ${edit})`, async (t) => {
    const e = env(t);
    const couch = fakeCouch(t, { a: remote('a', {}) });
    const sync = couch.sync(e);
    await sync.syncAll();
    const old = e.vault.detail('a');
    const markdown = edit ? 'changed' : old.markdown;
    couch.docs.a = remote('a', { _rev: '10-r', folder: 'New/Sub', markdown });
    await sync.syncAll();
    const next = e.vault.detail('a');
    assert.equal(next.relPath, 'PERSONAL/New/Sub/a.md');
    assert.equal(next.markdown, markdown);
    assert.equal(next.version, old.version + Number(edit));
    assert.ok(!e.has(old.relPath));
    assert.equal(couch.puts().length, 0);
  });
}

test('a move pushes the folder even when file bytes already match', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  e.put('PERSONAL/A/x.md', doc({ id: 'x', folder: 'B', domain: 'PERSONAL', is_proposal: false }, 'body'));
  e.vault.reconcile();
  await sync.syncAll();
  assert.equal(couch.docs.x.folder, 'A');
  e.vault.moveNote('x', 'B');
  await sync.syncAll();
  assert.equal(couch.docs.x.folder, 'B');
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

test('a PUT completing after a byte-identical move cannot mark the new folder synced', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  e.put('PERSONAL/A/x.md', doc({ id: 'x', folder: 'B', domain: 'PERSONAL', is_proposal: false }, 'body'));
  e.vault.reconcile();
  const request = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const response = await request(url, init);
    if (init?.method === 'PUT' && couch.puts().length === 1) e.vault.moveNote('x', 'B');
    return response;
  };
  await sync.pushNote('x');
  assert.equal(couch.docs.x.folder, 'A');
  await sync.syncAll();
  assert.equal(couch.docs.x.folder, 'B');
});

test('API folder events are not repeated on watcher replay', (t) => {
  const e = env(t);
  e.vault.createFolder('PERSONAL', 'New/Sub');
  e.vault.ingestChanged(['PERSONAL/New']);
  e.vault.reconcile();
  assert.deepEqual(e.events, [{ type: 'folders', domain: 'PERSONAL' }]);
});

test('assets sync as immutable attachments, WORK stays local and EXTRAS requires opt-in', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  const personal = Buffer.from('GIF89apersonal');
  const secret = Buffer.from('GIF89awork-secret');
  const p = writeAsset(e.vault.store, 'PERSONAL', personal);
  const w = writeAsset(e.vault.store, 'WORK', secret);
  const x = writeAsset(e.vault.store, 'EXTRAS', Buffer.from('GIF89aextras'));
  assert.equal(await sync.pushAsset('WORK', w), false);
  assert.equal(await sync.pushAsset('PERSONAL', p), true);
  assert.equal((await sync.syncAll()).ok, true);
  const id = 'asset:PERSONAL:' + p;
  assert.deepEqual(Object.keys(couch.docs), [id]);
  assert.equal(couch.docs[id].type, 'vault_asset');
  assert.deepEqual(couch.docs[id]._attachments, { [p]: { content_type: 'image/gif', data: personal.toString('base64') } });
  assert.equal(couch.puts().length, 1);
  await couch.sync(e, true).syncAll();
  assert.ok(couch.docs['asset:EXTRAS:' + x]);
  const other = env(t);
  const wid = 'asset:WORK:' + w;
  couch.docs[wid] = { _id: wid, type: 'vault_asset', domain: 'WORK' };
  couch.docs.note = remote('note', { markdown: `![p](../Assets/${p})` });
  assert.equal((await couch.sync(other).syncAll()).ok, true);
  assert.deepEqual(readAsset(other.vault.store, 'PERSONAL', p), personal);
  assert.ok(!other.has('WORK/Assets/' + w) && !other.has('EXTRAS/Assets/' + x));
  assert.ok(!couch.sent.some((r) => r.url.includes(w) || r.body.includes(secret.toString('base64'))));
  fs.unlinkSync(path.join(other.vaultDir, 'PERSONAL/Assets', p));
  (couch.docs[id]._attachments as Record<string, { data: string }>)[p].data = secret.toString('base64');
  assert.equal((await couch.sync(other).syncAll()).ok, false);
  assert.ok(!other.has('PERSONAL/Assets/' + p));
});

test('bad assets are reported individually while healthy images and notes sync both ways', async (t) => {
  const e = env(t, { files: { 'PERSONAL/Notes/local.md': doc({ id: 'local' }, 'send') } });
  const good = writeAsset(e.vault.store, 'PERSONAL', Buffer.from('GIF89agood'));
  const dir = path.join(e.vaultDir, 'PERSONAL/Assets');
  const wrong = '0000000000000000.gif';
  const large = '1111111111111111.gif';
  const linked = '2222222222222222.gif';
  const bad = '3333333333333333.gif';
  fs.writeFileSync(path.join(dir, wrong), 'GIF89awrong');
  fs.writeFileSync(path.join(dir, large), Buffer.alloc(5 * 1024 * 1024 + 1));
  fs.writeFileSync(path.join(e.tmp, 'original.gif'), 'GIF89alink');
  fs.linkSync(path.join(e.tmp, 'original.gif'), path.join(dir, linked));
  const id = 'asset:PERSONAL:' + bad;
  const couch = fakeCouch(t, {
    [id]: { _id: id, type: 'vault_asset', domain: 'PERSONAL', _attachments: { [bad]: { data: 'invalid' } } },
    incoming: remote('incoming', { markdown: `![x](../Assets/${bad})` }),
  });
  const sync = couch.sync(e);
  const result = await sync.syncAll();
  assert.equal(result.ok, false);
  assert.equal(sync.getStatus().connected, true);
  assert.equal(sync.getStatus().lastError, result.error);
  for (const file of [wrong, large, linked, bad]) assert.ok(result.error?.includes(file));
  assert.equal(couch.sent.filter((req) => req.url.includes(bad)).length, 1);
  assert.ok(couch.docs['asset:PERSONAL:' + good]);
  assert.equal(couch.docs.local.markdown, 'send');
  assert.match(e.vault.detail('incoming').markdown, /Assets/);
  assert.ok(!e.has('PERSONAL/Assets/' + bad));
});

test('unsafe Assets directory does not block notes or other allowed domains', async (t) => {
  const e = env(t, { files: { 'PERSONAL/Notes/local.md': doc({ id: 'local' }, 'send') } });
  const secret = writeAsset(e.vault.store, 'WORK', Buffer.from('GIF89asecret'));
  fs.symlinkSync(path.join(e.vaultDir, 'WORK/Assets'), path.join(e.vaultDir, 'PERSONAL/Assets'));
  const extra = writeAsset(e.vault.store, 'EXTRAS', Buffer.from('GIF89aextra'));
  const couch = fakeCouch(t, { incoming: remote('incoming', { markdown: '![x](../Assets/1234567890abcdef.png)' }) });
  const result = await couch.sync(e, true).syncAll();
  assert.match(result.error ?? '', /list PERSONAL\/Assets/);
  assert.equal(couch.docs.local.markdown, 'send');
  assert.ok(e.vault.detail('incoming'));
  assert.ok(couch.docs['asset:EXTRAS:' + extra]);
  assert.ok(!couch.sent.some((r) => r.url.includes(secret) || r.body.includes(secret)));
});

test('trashed rejection stays out of scans and sync, including a stale remote pull', async (t) => {
  const e = env(t);
  const proposal = e.vault.create({ title: 'Obsolete', domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
  const note = e.vault.setStatus(proposal.id, 'rejected');
  const couch = fakeCouch(t);
  const sync = couch.sync(e);
  await sync.syncAll();
  const stale = couch.docs[note.id];
  assert.ok(stale);
  const { trashPath } = e.vault.deleteRejected(note.id, 'PERSONAL', note.version);
  e.vault.ingestChanged([note.relPath]);
  e.vault.reconcile();
  couch.docs[note.id] = { ...stale, domain: 'WORK' };
  assert.equal(await sync.removeNote(note.id), false);
  assert.ok(!couch.sent.some(r => r.method === 'DELETE'));
  couch.docs[note.id] = stale;
  assert.equal((await sync.syncAll()).ok, true);
  assert.ok(couch.sent.some(r => r.method === 'DELETE'));
  assert.equal(couch.docs[note.id], undefined);
  couch.docs[note.id] = stale;
  assert.equal((await sync.syncAll()).ok, true);
  e.vault.init();
  assert.ok(e.has(trashPath));
  assert.ok(!e.has(note.relPath));
  assert.deepEqual(e.rows(), []);
  assert.deepEqual(e.vault.tree('PERSONAL').notes, []);
  assert.deepEqual(e.vault.search('PERSONAL', 'Obsolete', true), []);
  assert.throws(() => e.vault.detail(note.id), /not found/);
});
