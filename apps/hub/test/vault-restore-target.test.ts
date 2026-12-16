/** Restoring a deleted note never overwrites a live one; the preview names the path restore will use. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { SESSIONS, doc, setup } from './vaultHelpers.js';

async function env(t: TestContext) {
  const e = setup();
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  registerVaultRoutes(app, { db: e.db, vault: e.vault, sessionInfo: (id) => SESSIONS[id] });
  t.after(async () => { await app.close(); e.cleanup(); });
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({ method, url: `/api/vault${url}`, payload });
    return { status: res.statusCode, body: res.json() };
  };
  /** A note that was deleted on disk and confirmed: a tombstone holding its old path. */
  const tombstone = (title: string, domain: 'PERSONAL' | 'WORK' = 'PERSONAL') => {
    const n = e.vault.create({ title, folder: '', domain, isProposal: false });
    fs.unlinkSync(`${e.vaultDir}/${n.rel_path}`);
    e.db.db.prepare('UPDATE vault_notes SET deleted_at = ? WHERE id = ?').run(e.clock.now, n.id);
    return n;
  };
  return { ...e, call, tombstone };
}

const url = (id: string, tail: string) => `/notes/${encodeURIComponent(id)}/${tail}`;

test('no collision: preview and restore both use the original path and keep the id', async (t) => {
  const e = await env(t);
  const n = e.tombstone('Plan');
  const preview = await e.call('GET', `${url(n.id, 'restore-preview')}?domain=PERSONAL`);
  assert.equal(preview.status, 200);
  assert.deepEqual([preview.body.relPath, preview.body.original, preview.body.renamed], [n.rel_path, n.rel_path, false]);
  const res = await e.call('POST', url(n.id, 'restore'), { domain: 'PERSONAL' });
  assert.equal(res.status, 200);
  assert.equal(res.body.note.id, n.id);
  assert.equal(res.body.note.relPath, preview.body.relPath);
  assert.ok(e.has(n.rel_path!));
});

test('collision: preview names Name (1).md and restore writes there, leaving the live note alone', async (t) => {
  const e = await env(t);
  const old = e.tombstone('Plan');
  // A different note (own id) now sits where the deleted one was.
  e.put(old.rel_path!, doc({ id: 'live-plan', title: 'Plan', domain: 'PERSONAL' }, 'live body'));
  e.vault.reconcile();
  const live = e.vault.row('live-plan')!;
  assert.equal(live.rel_path, old.rel_path, 'the live note took the deleted note\'s path');
  const liveBefore = e.read(live.rel_path!);

  const preview = await e.call('GET', `${url(old.id, 'restore-preview')}?domain=PERSONAL`);
  assert.equal(preview.body.renamed, true);
  assert.equal(preview.body.relPath, old.rel_path!.replace(/\.md$/, ' (1).md'));

  const res = await e.call('POST', url(old.id, 'restore'), { domain: 'PERSONAL' });
  assert.equal(res.status, 200);
  assert.equal(res.body.note.id, old.id);
  assert.equal(res.body.note.relPath, preview.body.relPath);
  assert.equal(e.read(live.rel_path!), liveBefore);
  assert.equal(e.vault.row(live.id)?.rel_path, live.rel_path);
  assert.ok(e.has(preview.body.relPath));
});

test('a second restore to the same path takes the next free number', async (t) => {
  const e = await env(t);
  const a = e.tombstone('Plan');
  const b = e.tombstone('Plan');
  assert.notEqual(a.rel_path, b.rel_path, 'create avoids a tombstone path');
  e.db.db.prepare('UPDATE vault_notes SET rel_path = ? WHERE id = ?').run(a.rel_path, b.id);
  assert.equal((await e.call('POST', url(a.id, 'restore'), {})).body.note.relPath, a.rel_path);
  const preview = await e.call('GET', `${url(b.id, 'restore-preview')}?domain=PERSONAL`);
  assert.equal(preview.body.relPath, a.rel_path!.replace(/\.md$/, ' (1).md'));
  assert.equal((await e.call('POST', url(b.id, 'restore'), {})).body.note.relPath, preview.body.relPath);
});

test('restore and preview never cross domains', async (t) => {
  const e = await env(t);
  const n = e.tombstone('Secret', 'WORK');
  assert.equal((await e.call('GET', `${url(n.id, 'restore-preview')}?domain=PERSONAL`)).status, 403);
  assert.equal((await e.call('GET', `${url(n.id, 'restore-preview')}`)).status, 400);
  assert.equal((await e.call('POST', url(n.id, 'restore'), { domain: 'PERSONAL' })).status, 403);
  assert.ok(e.vault.row(n.id)?.deleted_at, 'still deleted');
});
