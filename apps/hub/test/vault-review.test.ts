/** Regressions for the seven bugs found in review. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { CouchVaultSync } from '../src/couchdb.js';
import { HubDatabase } from '../src/db.js';
import { VaultService } from '../src/vault/service.js';
import { doc, setup } from './vaultHelpers.js';

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

type Doc = Record<string, unknown>;

/** A CouchDB behind a mocked fetch, with a hook to act while `_all_docs` is in flight. */
function fakeCouch(t: TestContext, e: ReturnType<typeof setup>) {
  const docs: Record<string, Doc> = {};
  const hooks: { allDocs?: () => Promise<void> } = {};
  let rev = 0;
  const original = globalThis.fetch;
  t.after(() => void (globalThis.fetch = original));
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const id = decodeURIComponent(url.split('/vault/')[1]?.split('?')[0] ?? '');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (method === 'HEAD') return new Response(null, { status: 200 });
    if (id === '_all_docs') {
      const answer = JSON.stringify({ rows: Object.values(docs).map((d) => ({ id: d._id, doc: d })) });
      const hook = hooks.allDocs;
      hooks.allDocs = undefined;
      await hook?.();
      return new Response(answer);
    }
    if (method === 'DELETE') {
      delete docs[id];
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init.body));
      if (docs[id]?._rev !== body._rev) return json({}, 409);
      docs[id] = { ...body, _rev: `${++rev}-x` };
      return json({ rev: docs[id]._rev });
    }
    return docs[id] ? json(docs[id]) : json({}, 404);
  }) as typeof fetch;
  return { docs, hooks, sync: new CouchVaultSync(e.db, e.vault, { url: 'http://couch.test', dbName: 'vault', intervalMs: 0 }) };
}

const note = (title: string, extra: { isProposal?: boolean } = {}) => ({
  title,
  folder: '',
  domain: 'PERSONAL' as const,
  isProposal: Boolean(extra.isProposal),
});

test('1: a body opening with a --- rule survives a save and a CouchDB pull', async (t) => {
  const e = env(t);
  const a = e.vault.create(note('Slides'));
  for (const text of ['---\n\nFirst section, important.\n\n---\n\nSecond section', '---\nkey: value\n---\nrest']) {
    const saved = e.vault.save(a.id, e.vault.detail(a.id).version, text);
    assert.equal(saved.markdown, text);
    assert.ok(e.read(saved.relPath).endsWith(`\n---\n\n${text}\n`));
    e.vault.reconcile();
    assert.equal(e.vault.detail(a.id).markdown, text);
  }
  const couch = fakeCouch(t, e);
  couch.docs.pulled = { _id: 'pulled', _rev: '1-r', type: 'vault_note', title: 'P', domain: 'PERSONAL', markdown: '---\na: 1\n---\nz' };
  await couch.sync.syncAll();
  assert.equal(e.vault.detail('pulled').markdown, '---\na: 1\n---\nz');
});

test('1: an existing file opening with a rule keeps every line', (t) => {
  const files = {
    'PERSONAL/Notes/r.md': '---\nTop secret paragraph.\n\n---\nTail\n',
    'PERSONAL/Notes/s.md': '---\n\nNote: not a header\n\n---\nTail\n',
    'PERSONAL/Notes/y.md': '---\nid: y\ndate created: 2026\ndescription: |\n  two\n  lines\ntags:\n- a\n---\nbody\n',
  };
  const e = env(t, { files });
  for (const [rel, raw] of Object.entries(files).slice(0, 2)) {
    const n = e.vault.detail(rel.slice(0, -3));
    assert.equal(n.markdown, raw.trimEnd());
    e.vault.save(n.id, n.version, `${n.markdown}\nedit`);
    assert.ok(e.read(rel).includes(`${raw.trimEnd()}\nedit`));
  }
  assert.deepEqual([e.vault.detail('y').markdown, e.vault.detail('y').tags], ['body', ['a']]);
});

test('2: a missing or empty vault root deletes nothing, here or on CouchDB', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t, e);
  e.vault.create(note('Keep'));
  await couch.sync.pushNote('keep');
  fs.renameSync(e.vaultDir, `${e.vaultDir}.away`);
  for (const emptyMountPoint of [false, true]) {
    if (emptyMountPoint) fs.mkdirSync(e.vaultDir, { recursive: true });
    const restarted = new VaultService(e.db, { vaultDir: e.vaultDir, log: () => {} });
    restarted.subscribe((ev) => assert.notEqual(ev.type, 'deleted'));
    restarted.init();
    restarted.reconcile();
    restarted.ingestChanged(['PERSONAL/Notes/keep.md']);
    await couch.sync.syncAll();
    assert.equal(fs.existsSync(e.vaultDir), emptyMountPoint);
    assert.equal(e.rows().length, 1);
    assert.deepEqual(Object.keys(couch.docs), ['keep']);
    assert.throws(() => restarted.save('keep', 1, 'x'), /not available/);
  }
  fs.rmdirSync(e.vaultDir);
  fs.renameSync(`${e.vaultDir}.away`, e.vaultDir);
  e.vault.reconcile();
  assert.equal(e.vault.detail('keep').version, 1);
});

test('3: a push never overwrites a different remote body, whatever the timestamps', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t, e);
  e.vault.create(note('Two'));
  await couch.sync.pushNote('two');
  couch.docs.two = { ...couch.docs.two, _rev: '99-phone', markdown: 'PHONE EDIT', updated_at: '2026-12-14T00:01:00Z' };
  e.clock.now += 600_000;
  e.vault.save('two', 1, 'LAPTOP EDIT');
  await couch.sync.pushNote('two');
  assert.equal(couch.docs.two.markdown, 'LAPTOP EDIT');
  assert.equal(e.vault.detail('two').conflict, true);
  assert.deepEqual(e.rows().filter((n) => n.id !== 'two').map((n) => n.markdown), ['PHONE EDIT']);
});

test('4: a save made while a sync is in flight is not rolled back', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t, e);
  e.vault.create(note('Race'));
  await couch.sync.pushNote('race');
  couch.hooks.allDocs = async () => {
    e.clock.now += 5000;
    e.vault.save('race', 1, 'NEW TEXT');
    await couch.sync.pushNote('race');
  };
  await couch.sync.syncAll();
  const now = e.vault.detail('race');
  assert.deepEqual([now.markdown, now.version, now.conflict], ['NEW TEXT', 2, false]);
  assert.equal(couch.docs.race.markdown, 'NEW TEXT');
  assert.equal(e.rows().length, 1);
});

test('5: migration reads domain in any case and never guesses PERSONAL', async (t) => {
  const e = env(t, {
    files: {
      'Notes/lower.md': doc({ id: 'lower', domain: 'work' }, 'ACME'),
      'Notes/title.md': doc({ id: 'title', domain: 'Work' }, 'ACME'),
      'Notes/typo.md': doc({ id: 'typo', domain: 'wrok' }, 'ACME'),
      'Notes/odd.md': '---\nsome words that break it\ndomain: WORK\n---\nACME\n',
    },
    init: false,
  });
  e.db.db
    .prepare("INSERT INTO vault_notes (id, folder, title, domain, markdown) VALUES (?, 'Notes', ?, ?, 'ACME')")
    .run('dbtypo', 'dbtypo', 'Office');
  e.vault.init();
  const couch = fakeCouch(t, e);
  await couch.sync.syncAll();
  assert.deepEqual(Object.keys(couch.docs), []);
  assert.equal(e.vault.detail('lower').domain, 'WORK');
  assert.equal(e.vault.detail('title').domain, 'WORK');
  assert.equal(e.vault.detail('typo').relPath, 'Notes/typo.md');
  assert.equal(e.vault.detail('dbtypo').domain, 'UNASSIGNED');
  assert.ok(e.has('WORK/Notes/odd.md'));
});

test('6: the old POST body rewriting an approved proposal sends it back to review', (t) => {
  const e = env(t);
  e.vault.create(note('Plan', { isProposal: true }));
  e.vault.setStatus('plan', 'approved');
  assert.equal(e.vault.legacySave({ id: 'plan', title: 'Plan', markdown: '# Plan' }).status, 'approved');
  const rewritten = e.vault.legacySave({ id: 'plan', title: 'Plan', markdown: 'other plan', status: 'approved' });
  assert.equal(rewritten.status, 'review');
});

test('7: oversize saves are refused and the note stays editable', (t) => {
  const e = env(t);
  e.vault.create(note('Big'));
  const huge = 'x'.repeat(1100_000);
  assert.throws(() => e.vault.save('big', 1, huge), { statusCode: 413 });
  assert.throws(() => e.vault.legacySave({ id: 'big', title: 'Big', markdown: huge }), { statusCode: 413 });
  assert.equal(e.vault.save('big', 1, 'small').version, 2);
});

test('7: an approved file grown past the limit loses its approval', (t) => {
  const e = env(t);
  e.vault.create(note('Plan', { isProposal: true }));
  e.vault.setStatus('plan', 'approved');
  const rel = e.vault.detail('plan').relPath;
  const small = e.read(rel);
  e.put(rel, small + 'x'.repeat(1100_000));
  e.vault.ingestChanged([rel]);
  assert.equal(e.vault.detail('plan').status, 'review');
  assert.match(e.read(rel), /^status: "review"$/m);
  assert.throws(() => e.vault.save('plan', e.vault.detail('plan').version, 'x'), { statusCode: 413 });
  e.vault.reconcile();
  assert.equal(e.vault.detail('plan').version, 3);
  // Shrunk back to the approved text, it still needs a new approval.
  fs.writeFileSync(path.join(e.vaultDir, rel), small);
  e.vault.reconcile();
  assert.equal(e.vault.detail('plan').status, 'review');
  assert.match(e.read(rel), /^status: "review"$/m);
});

test('a pre-autosave database migrates without losing history, and restart keeps both revisions', (t) => {
  const e = env(t);
  const n = e.vault.create(note('Migration'));
  e.db.db.exec('ALTER TABLE vault_notes DROP COLUMN autosave_stamp; ALTER TABLE vault_note_revisions DROP COLUMN autosave_stamp');
  const db = new HubDatabase(path.dirname(e.db.dbPath));
  try {
    const migrated = new VaultService(db, { vaultDir: e.vaultDir });
    const saved = migrated.save(n.id, 1, 'edit', { baseText: n.markdown, autosave: true });
    const reopened = new VaultService(db, { vaultDir: e.vaultDir });
    reopened.init();
    assert.equal(reopened.detail(n.id).autosaveStamp, saved.autosaveStamp);
    assert.equal(reopened.revision(n.id, 1).markdown, n.markdown);
    assert.equal(reopened.revision(n.id, '1.' + saved.autosaveStamp).markdown, 'edit');
    assert.equal(reopened.revisions(n.id).length, 2);
  } finally {
    db.db.close();
  }
});

test('CouchDB round trip retains the autosave stamp until a normal sync edit', async (t) => {
  const e = env(t);
  const couch = fakeCouch(t, e);
  const n = e.vault.create(note('Daily'));
  const saved = e.vault.save(n.id, 1, 'edit', { baseText: n.markdown, autosave: true });
  await couch.sync.pushNote(n.id);
  const pushed = couch.docs[n.id];
  assert.equal(pushed.autosave_stamp, saved.autosaveStamp);
  couch.docs.copy = { ...pushed, _id: 'copy', _rev: '1-copy' };
  await couch.sync.syncAll();
  assert.equal(e.vault.detail('copy').autosaveStamp, saved.autosaveStamp);
  couch.docs.copy = { ...couch.docs.copy, _rev: '2-copy', markdown: 'external' };
  await couch.sync.syncAll();
  const external = e.vault.detail('copy');
  assert.deepEqual([external.version, external.autosaveStamp], [2, null]);
});
