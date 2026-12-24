/** Trash and Purge: any live note can be deleted to Trash; only a Trash item can be purged for good. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { SESSIONS, setup } from './vaultHelpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');

async function env(t: TestContext) {
  const e = setup();
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  registerVaultRoutes(app, { db: e.db, vault: e.vault, sessionInfo: (id) => SESSIONS[id] });
  t.after(async () => { await app.close(); e.cleanup(); });
  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: `/api/vault${url}`, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const count = (table: string, id: string) =>
    (e.db.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === 'vault_notes' ? 'id' : 'note_id'} = ?`).get(id) as { n: number }).n;
  /** Creates a note and deletes it through the API, so it sits in Trash like a user-deleted one. */
  const trashed = async (title: string, opts: { domain?: 'PERSONAL' | 'WORK'; isProposal?: boolean; body?: string } = {}) => {
    const domain = opts.domain ?? 'PERSONAL';
    let n = e.vault.create({ title, folder: '', domain, isProposal: opts.isProposal ?? false });
    if (opts.body) e.vault.save(n.id, n.version, opts.body);
    n = e.vault.row(n.id)!;
    const res = await call('DELETE', `/notes/${encodeURIComponent(n.id)}`, { domain, baseVersion: n.version });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return e.vault.row(n.id)!;
  };
  return { ...e, call, count, trashed };
}

const purgeUrl = (id: string) => `/notes/${encodeURIComponent(id)}/purge`;

test('any live note can be deleted to Trash and restored', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Plain');
  assert.ok(n.deleted_at);
  assert.equal(e.has(n.rel_path!), false);
  assert.deepEqual(e.vault.tree('PERSONAL').deleted.map((d) => d.id), [n.id]);
  assert.equal((await e.call('POST', `/notes/${n.id}/restore`, { domain: 'PERSONAL' })).status, 200);
  assert.ok(e.has(n.rel_path!));
});

test('delete refuses another domain', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Secret', folder: '', domain: 'WORK', isProposal: false });
  const res = await e.call('DELETE', `/notes/${n.id}`, { domain: 'PERSONAL', baseVersion: n.version });
  assert.equal(res.status, 403);
  assert.ok(e.has(n.rel_path!));
});

test('purge removes record, revisions, links and path history; the decision log stays', async (t) => {
  const e = await env(t);
  const p = e.vault.create({ title: 'Idea', folder: '', domain: 'PERSONAL', isProposal: true, sessionId: 's1' });
  e.vault.setStatus(p.id, 'changes_requested', 1);
  const live = e.vault.row(p.id)!;
  const del = await e.call('DELETE', `/notes/${p.id}`, { domain: 'PERSONAL', baseVersion: live.version });
  assert.equal(del.status, 200);
  const decisions = (e.db.db.prepare('SELECT COUNT(*) AS n FROM vault_decisions WHERE note_id = ?').get(p.id) as { n: number }).n;
  assert.ok(decisions > 0);
  assert.ok(e.count('vault_note_revisions', p.id) > 0);

  const res = await e.call('POST', purgeUrl(p.id), { domain: 'PERSONAL' });
  assert.equal(res.status, 200);
  assert.equal(e.vault.row(p.id), undefined);
  for (const table of ['vault_notes', 'vault_note_revisions', 'vault_note_links', 'vault_old_paths', 'vault_identity']) {
    assert.equal(e.count(table, p.id), 0, table);
  }
  assert.equal(e.count('vault_decisions', p.id), decisions, 'decision log is append-only');
  assert.deepEqual(e.vault.tree('PERSONAL').deleted, []);
  assert.equal((await e.call('POST', purgeUrl(p.id), { domain: 'PERSONAL' })).status, 404);
});

test('a live note is never purged', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Keep', folder: '', domain: 'PERSONAL', isProposal: false });
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.status, 409);
  assert.ok(e.vault.row(n.id));
  assert.ok(e.has(n.rel_path!));
});

test('purge never crosses domains and needs a valid domain', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Secret', { domain: 'WORK' });
  assert.equal((await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' })).status, 403);
  assert.equal((await e.call('POST', purgeUrl(n.id), {})).status, 400);
  assert.ok(e.vault.row(n.id), 'still in Trash');
  assert.equal((await e.call('POST', purgeUrl(n.id), { sessionId: 'w1', domain: 'PERSONAL' })).status, 403);
  assert.ok(e.vault.row(n.id));
  assert.equal((await e.call('POST', purgeUrl(n.id), { sessionId: 'w1', domain: 'WORK' })).status, 200, 'own WORK session may purge its own domain');
});

test('paused deletes, conflicts and returned files are left alone', async (t) => {
  const e = await env(t);
  const paused = e.vault.create({ title: 'Paused', folder: '', domain: 'PERSONAL', isProposal: false });
  e.db.db.prepare('UPDATE vault_notes SET delete_pending = 1 WHERE id = ?').run(paused.id);
  assert.equal((await e.call('POST', purgeUrl(paused.id), { domain: 'PERSONAL' })).status, 409);

  const flagged = await e.trashed('Flagged');
  e.db.db.prepare('UPDATE vault_notes SET conflict = 1 WHERE id = ?').run(flagged.id);
  assert.equal((await e.call('POST', purgeUrl(flagged.id), { domain: 'PERSONAL' })).status, 409);

  const reported = await e.trashed('Reported');
  e.db.db.prepare('INSERT INTO vault_sync_conflicts VALUES (?, ?)').run(reported.rel_path, reported.id);
  assert.equal((await e.call('POST', purgeUrl(reported.id), { domain: 'PERSONAL' })).status, 409);

  const back = await e.trashed('Back');
  e.db.db.prepare('UPDATE vault_notes SET returned_path = ?, returned_sha = ? WHERE id = ?').run(back.rel_path, 'x', back.id);
  assert.equal((await e.call('POST', purgeUrl(back.id), { domain: 'PERSONAL' })).status, 409);

  for (const n of [paused, flagged, reported, back]) assert.ok(e.vault.row(n.id), n.title);
});

test('an unshared image next to the note goes; a shared one stays', async (t) => {
  const e = await env(t);
  e.put('PERSONAL/Assets/aaaaaaaaaaaaaaaa.png', PNG as unknown as string);
  e.put('PERSONAL/Assets/bbbbbbbbbbbbbbbb.png', PNG as unknown as string);
  const other = e.vault.create({ title: 'Other', folder: '', domain: 'PERSONAL', isProposal: false });
  e.vault.save(other.id, other.version, '# Other\n\n![[bbbbbbbbbbbbbbbb.png]]');
  const n = await e.trashed('Pics', { body: '# Pics\n\n![[aaaaaaaaaaaaaaaa.png]]\n![[bbbbbbbbbbbbbbbb.png]]\n![[../x.png]]' });
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.assets, ['PERSONAL/Assets/aaaaaaaaaaaaaaaa.png']);
  assert.equal(e.has('PERSONAL/Assets/aaaaaaaaaaaaaaaa.png'), false);
  assert.equal(e.has('PERSONAL/Assets/bbbbbbbbbbbbbbbb.png'), true);
});

// ---- the copy in the vault trash ----
import fs from 'node:fs';
import path from 'node:path';

const trashFiles = (vaultDir: string, domain = 'PERSONAL') => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const ent of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(path.join(vaultDir, domain, '.trash'));
  return out;
};

test('delete records the trash path, and purge removes that copy and its empty folders', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Gone', { body: '# Gone' });
  assert.match(n.trash_path ?? '', /^PERSONAL\/\.trash\/deleted-[^/]+\/.+\.md$/);
  assert.ok(e.has(n.trash_path!));
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.body.trash, 'removed');
  assert.deepEqual(trashFiles(e.vaultDir), []);
  assert.equal(e.has(path.dirname(n.trash_path!)), false, 'the empty batch folder goes too');
});

test('restore leaves no stale copy in the trash', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Back', { body: '# Back' });
  assert.equal(trashFiles(e.vaultDir).length, 1);
  assert.equal((await e.call('POST', `/notes/${n.id}/restore`, { domain: 'PERSONAL' })).status, 200);
  assert.deepEqual(trashFiles(e.vaultDir), []);
  assert.ok(e.has(n.rel_path!));
  assert.equal(e.vault.row(n.id)?.trash_path ?? null, null);
});

test('an older item without a recorded path is found by its id when exactly one file matches', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Legacy', { body: '# Legacy' });
  const mate = await e.trashed('Mate', { body: '# Mate' });
  e.db.db.prepare('UPDATE vault_notes SET trash_path = NULL WHERE id = ?').run(n.id);
  assert.equal(trashFiles(e.vaultDir).length, 2);
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.body.trash, 'removed');
  const left = trashFiles(e.vaultDir);
  assert.equal(left.length, 1, 'only the matching copy went');
  assert.match(fs.readFileSync(left[0], 'utf8'), new RegExp(mate.id));
});

test('two candidate copies are never guessed at: both stay and the purge says so', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Twice', { body: '# Twice' });
  const original = e.read(n.trash_path!);
  // A second batch folder holding the same note, as left by an earlier delete.
  e.put(n.trash_path!.replace(/deleted-[^/]+/, 'deleted-other'), original);
  e.db.db.prepare('UPDATE vault_notes SET trash_path = NULL WHERE id = ?').run(n.id);
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.status, 200);
  assert.equal(res.body.trash, 'left');
  assert.equal(trashFiles(e.vaultDir).length, 2);
  assert.equal(e.vault.row(n.id), undefined, 'the record itself is gone');
});

test('a copy that is not this note is never removed', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Mine', { body: '# Mine' });
  e.db.db.prepare('UPDATE vault_notes SET trash_path = NULL WHERE id = ?').run(n.id);
  const file = path.join(e.vaultDir, n.trash_path!);
  fs.writeFileSync(file, '---\nid: "someone-else"\n---\n\nnot mine\n');
  const res = await e.call('POST', purgeUrl(n.id), { domain: 'PERSONAL' });
  assert.equal(res.body.trash, 'none');
  assert.ok(fs.existsSync(file));
});

test('a WORK session id is enforced on purge, restore and the preview', async (t) => {
  const e = await env(t);
  const n = await e.trashed('Work item', { domain: 'WORK', body: '# W' });
  const wrong = { sessionId: 's1', domain: 'WORK' }; // a PERSONAL session
  assert.equal((await e.call('POST', purgeUrl(n.id), wrong)).status, 400);
  assert.equal((await e.call('POST', `/notes/${n.id}/restore`, wrong)).status, 400);
  assert.equal((await e.call('GET', `/notes/${n.id}/restore-preview?domain=WORK&sessionId=s1`)).status, 400);
  assert.equal((await e.call('GET', `/notes/${n.id}/restore-preview?domain=WORK&sessionId=w1`)).status, 200);
  assert.ok(e.vault.row(n.id)?.deleted_at, 'nothing changed');
});

test('Trash older than 30 days is purged automatically; newer items and live notes stay', async (t) => {
  const e = await env(t);
  const day = 24 * 60 * 60_000;
  const old = await e.trashed('Old');
  e.clock.now += 20 * day;
  const recent = await e.trashed('Recent');
  const live = e.vault.create({ title: 'Live', folder: '', domain: 'PERSONAL', isProposal: false });
  assert.deepEqual(e.vault.purgeExpiredTrash(), []);
  e.clock.now += 11 * day;
  assert.deepEqual(e.vault.purgeExpiredTrash(), [old.id]);
  assert.equal(e.vault.row(old.id), undefined);
  assert.ok(e.vault.row(recent.id));
  assert.ok(e.vault.row(live.id));
});
