/** Archiving: a move inside the domain that keeps everything about the note. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { forwardVaultEvents, registerVaultRoutes } from '../src/vault/routes.js';
import { VaultService } from '../src/vault/service.js';
import { PROJECTS, SESSIONS, doc, setup } from './vaultHelpers.js';

async function env(t: TestContext, files?: Record<string, string>) {
  const e = setup({ files, project: id => PROJECTS[id] });
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  const sent: Array<{ event: string; payload: Record<string, unknown> }> = [];
  forwardVaultEvents(e.vault, (event, payload) => sent.push({ event, payload: payload as Record<string, unknown> }));
  registerVaultRoutes(app, {
    db: e.db,
    vault: e.vault,
    sessionInfo: (id) => SESSIONS[id],
  });
  t.after(async () => {
    await app.close();
    e.cleanup();
  });
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: `/api/vault${url}`, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const propose = (title: string, extra: { sessionId?: string; domain?: 'PERSONAL' | 'WORK' } = {}) =>
    e.vault.create({ title, folder: '', domain: 'PERSONAL', isProposal: true, ...extra });
  return { ...e, call, sent, propose };
}

const one = (id: string) => `/notes/${encodeURIComponent(id)}`;
const ids = (notes: Array<{ id: string }>) => notes.map((n) => n.id);

test('archive and restore keep id, status, version, history, links and the file', async (t) => {
  const e = await env(t);
  const id = e.propose('Plan', { sessionId: 's1' }).id;
  e.vault.save(id, 1, '# Plan\n\nfinal');
  e.vault.setStatus(id, 'approved', 2);
  const folder = 'Wiki/Projects/Project One/proposals';
  const active = `PERSONAL/${folder}/plan.md`;
  const file = e.read(active);
  const history = e.vault.revisions(id);

  const archived = await e.call('POST', `${one(id)}/archive`, { baseVersion: 2 });
  assert.equal(archived.status, 200);
  const a = archived.body.note;
  assert.deepEqual(
    [a.id, a.relPath, a.folder, a.status, a.version, a.isProposal, a.archived, a.sessionIds],
    [id, `PERSONAL/Archive/${folder}/plan.md`, folder, 'approved', 2, true, true, ['s1']]
  );
  assert.ok(!e.has(active));
  assert.equal(e.read(a.relPath), file);
  e.vault.reconcile();
  e.vault.ingestChanged([active, a.relPath]);
  assert.equal(e.vault.detail(id).status, 'approved');
  assert.equal(e.rows().length, 1);
  assert.ok(!e.sent.some((s) => s.event === 'vault:deleted'));

  const restored = await e.call('POST', `${one(id)}/restore`, { sessionId: 's2' });
  const r = restored.body.note;
  assert.deepEqual(
    [r.relPath, r.status, r.version, r.archived, r.sessionIds],
    [active, 'approved', 2, false, ['s1']]
  );
  assert.equal(e.read(r.relPath), file);
  assert.deepEqual(e.vault.revisions(id), history);
  assert.equal(e.sent.at(-1)!.payload.restored, true);
});

test('archived notes are left out of listings, tree groups and search', async (t) => {
  const e = await env(t);
  const id = e.propose('Hidden', { sessionId: 's1' }).id;
  e.vault.archive(id);
  const listed = await e.call('GET', '/notes');
  assert.deepEqual(listed.body.notes, []);
  const tree = (await e.call('GET', '/tree?domain=PERSONAL&sessionId=s1')).body;
  assert.deepEqual([tree.notes, ids(tree.archived)], [[], [id]]);
  assert.ok(tree.archived[0].inSession && tree.archived[0].inProject);
  assert.deepEqual((await e.call('GET', '/search?domain=PERSONAL&q=hidden')).body.ids, []);
  assert.deepEqual((await e.call('GET', '/search?domain=PERSONAL&q=hidden&archived=1')).body.ids, [id]);
  // Still readable, with its history.
  assert.equal((await e.call('GET', one(id))).status, 200);
  assert.equal((await e.call('GET', `${one(id)}/revisions/1`)).status, 200);
});

test('refusals: stale version, edits while archived, wrong kind or state, unsorted', async (t) => {
  const e = await env(t, { 'Loose/u.md': doc({ id: 'u', domain: 'nope', is_proposal: true }, 'x') });
  const id = e.propose('Guard').id;
  const stale = await e.call('POST', `${one(id)}/archive`, { baseVersion: 9 });
  assert.deepEqual([stale.status, stale.body.current.id], [409, id]);
  assert.equal((await e.call('POST', `${one(id)}/restore`)).status, 409);

  // A change on disk the hub has not seen yet also makes the version stale.
  e.put('PERSONAL/Proposals/guard.md', e.read('PERSONAL/Proposals/guard.md') + '\nmore\n');
  assert.equal((await e.call('POST', `${one(id)}/archive`, { baseVersion: 1 })).status, 409);
  assert.ok(e.has('PERSONAL/Proposals/guard.md'));

  e.vault.archive(id);
  assert.equal((await e.call('POST', `${one(id)}/archive`)).status, 409);
  assert.equal((await e.call('PUT', one(id), { baseVersion: 2, markdown: 'no' })).status, 409);
  assert.equal((await e.call('POST', `${one(id)}/decision`, { status: 'approved', baseVersion: 1 })).status, 409);
  assert.equal((await e.call('POST', '/notes', { id, title: 't', markdown: 'no' })).status, 409);

  const note = e.vault.create({ title: 'Plain', folder: '', domain: 'PERSONAL', isProposal: false });
  assert.equal((await e.call('POST', `${one(note.id)}/archive`)).status, 400);
  assert.equal(e.vault.detail('u').domain, 'UNASSIGNED');
  assert.equal((await e.call('POST', `${one('u')}/archive`)).status, 400);
  assert.equal((await e.call('POST', `${one('missing')}/archive`)).status, 404);
  assert.throws(() => e.vault.create({ title: 'x', folder: 'Archive/Proposals', domain: 'PERSONAL', isProposal: true }));
});

test('a taken path is never overwritten, on the way in or out', async (t) => {
  const e = await env(t, { 'PERSONAL/Archive/Proposals/dup.md': doc({ id: 'old', title: 'Old' }, 'old body') });
  const first = e.propose('Dup').id;
  const a = e.vault.archive(first);
  assert.equal(a.relPath, 'PERSONAL/Archive/Proposals/dup-2.md');
  const second = e.propose('Dup').id;
  assert.notEqual(second, first);
  assert.equal(e.vault.detail(second).relPath, 'PERSONAL/Proposals/dup.md');
  const occupant = e.read('PERSONAL/Proposals/dup.md');
  e.put('PERSONAL/Proposals/dup-2.md', 'stranger');

  const back = e.vault.restore(first);
  assert.equal(back.relPath, 'PERSONAL/Proposals/dup-2-2.md');
  assert.equal(e.read('PERSONAL/Proposals/dup.md'), occupant);
  assert.equal(e.read('PERSONAL/Proposals/dup-2.md'), 'stranger');
  assert.match(e.read('PERSONAL/Archive/Proposals/dup.md'), /old body/);
});

test('restore links the active session only when no earlier session exists', async (t) => {
  const e = await env(t);
  const restore = (id: string, sessionId?: string) => {
    e.vault.archive(id);
    return e.vault.restore(id, sessionId).sessionIds;
  };
  const none = e.propose('None').id;
  assert.deepEqual(restore(none), []);
  assert.deepEqual(restore(none, 'w1'), [], 'another domain is never linked');
  assert.deepEqual(restore(none, 's2'), ['s2']);

  const gone = e.propose('Gone').id;
  e.db.db
    .prepare("INSERT INTO vault_note_links (note_id, session_id, kind, created_at) VALUES (?, 'dead', 'created', '')")
    .run(gone);
  assert.deepEqual(restore(gone, 's1'), ['dead', 's1']);
});

test('a manual move on disk counts as archiving and restoring', async (t) => {
  // No is_proposal in the header: the kind comes from the folder.
  const e = await env(t, { 'PERSONAL/Proposals/hand.md': doc({ id: 'hand', status: 'review' }, 'body') });
  e.vault.setStatus('hand', 'approved', 1);
  const move = (from: string, to: string) => {
    fs.mkdirSync(path.dirname(path.join(e.vaultDir, to)), { recursive: true });
    fs.renameSync(path.join(e.vaultDir, from), path.join(e.vaultDir, to));
    e.vault.ingestChanged([from, to]);
    return e.vault.detail('hand');
  };
  // Dropped straight into Archive/, so the path no longer says "Proposals".
  let note = move('PERSONAL/Proposals/hand.md', 'PERSONAL/Archive/x/hand.md');
  assert.deepEqual([note.archived, note.isProposal, note.status], [true, true, 'approved']);
  note = move(note.relPath, 'PERSONAL/Notes/hand.md');
  assert.deepEqual([note.archived, note.isProposal, note.status], [false, true, 'approved']);
  assert.equal(e.sent.at(-1)!.payload.restored, true);
});

test('archived state survives a restart and a rebuilt index', async (t) => {
  const e = await env(t);
  const id = e.propose('Persist').id;
  e.vault.archive(id);
  e.db.db.exec('DELETE FROM vault_notes');
  const again = new VaultService(e.db, { settleMs: 0, vaultDir: e.vaultDir, sessionInfo: (s) => SESSIONS[s], log: () => {} });
  again.init();
  const note = again.detail(id);
  assert.deepEqual([note.archived, note.folder, note.isProposal], [true, 'Proposals', true]);
});

test('delete requires a current version in the requested domain, including in archive', async (t) => {
  const e = await env(t);
  const note = e.propose('Retired');
  const url = '/notes/' + encodeURIComponent(note.id);
  const remove = (baseVersion?: number, domain = 'PERSONAL') => e.call('DELETE', url, { baseVersion, domain });
  assert.equal((await remove()).status, 400);
  assert.equal((await remove(note.version + 1)).status, 409, 'any note can be deleted, but only at its current version');
  const rejected = e.vault.setStatus(note.id, 'rejected', note.version);
  assert.equal((await remove(note.version + 1)).status, 409);
  assert.equal((await remove(rejected.version, 'WORK')).status, 403);
  const archived = e.vault.archive(note.id, rejected.version);
  const original = e.read(archived.relPath);
  const result = await remove(archived.version);
  assert.equal(result.status, 200);
  assert.ok(result.body.trashPath.startsWith('PERSONAL/.trash/'));
  assert.ok(result.body.trashPath.endsWith(archived.relPath.slice('PERSONAL'.length)));
  assert.equal(e.read(result.body.trashPath), original);
  assert.ok(!e.has(archived.relPath));
  assert.ok(e.sent.some(x => x.event === 'vault:deleted' && x.payload.id === note.id));
  e.put(archived.relPath, original);
  e.vault.reconcile();
  assert.equal(e.vault.tree('PERSONAL').deleted[0].cameBack, true);
  const restored = await e.call('POST', url + '/restore');
  assert.equal(restored.status, 200);
  const second = await remove(restored.body.note.version);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.trashPath, result.body.trashPath);
  assert.equal(e.has(result.body.trashPath), false, 'restore removes the stale trash copy');
  assert.equal(e.read(second.body.trashPath), original);
});

test('delete refuses a symlinked trash directory', async (t) => {
  const e = await env(t);
  const note = e.vault.setStatus(e.propose('Keep').id, 'rejected', 1);
  fs.symlinkSync(e.tmp, path.join(e.vaultDir, 'PERSONAL/.trash'));
  assert.throws(() => e.vault.deleteRejected(note.id, 'PERSONAL', note.version), /trash/);
  assert.ok(e.has(note.relPath));
});

test('old paths after archive remove only unchanged returns and preserve divergent copies', async (t) => {
  const e = await env(t);
  const n = e.propose('Offline');
  const rel = n.rel_path!;
  const raw = e.read(rel);
  e.vault.archive(n.id);
  e.put(rel, raw);
  e.vault.reconcile();
  assert.equal(e.has(rel), false);
  assert.equal(e.rows().length, 1);
  e.put(rel, raw + 'phone edit');
  e.vault.reconcile();
  const copy = e.vault.tree('PERSONAL').notes[0];
  assert.equal(copy.conflict, true);
  assert.equal(copy.isProposal, false);
  assert.match(e.vault.detail(copy.id).markdown, /phone edit/);
  assert.equal(e.vault.detail(n.id).archived, true);
});

test('returned deleted text waits for a choice, including when edited on the phone', async (t) => {
  const e = await env(t);
  const n = e.propose('Return');
  const rejected = e.vault.setStatus(n.id, 'rejected', 1);
  const raw = e.read(rejected.relPath);
  e.vault.deleteRejected(n.id, 'PERSONAL', 1);
  e.put(rejected.relPath, raw);
  e.vault.reconcile();
  assert.equal(e.rows().length, 0);
  assert.equal(e.vault.tree('WORK').deleted.length, 0);
  assert.equal((await e.call('POST', one(n.id) + '/dismiss-return', { domain: 'PERSONAL' })).status, 200);
  assert.equal(e.has(rejected.relPath), false);
  e.put(rejected.relPath, raw + 'new');
  e.vault.reconcile();
  const restored = e.vault.restore(n.id);
  assert.match(restored.markdown, /new$/);
  assert.equal(restored.status, 'rejected');
  assert.equal(e.vault.revision(n.id, 1).markdown, rejected.markdown);
});
