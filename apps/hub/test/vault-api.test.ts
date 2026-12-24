/** P4: revisions and the HTTP API. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { forwardVaultEvents, registerVaultRoutes } from '../src/vault/routes.js';
import { PROJECTS, SESSIONS, doc, setup } from './vaultHelpers.js';

async function env(t: TestContext, extra: Partial<Parameters<typeof registerVaultRoutes>[1]> = {}) {
  const e = setup({ project: id => PROJECTS[id] });
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  const sent: Array<{ event: string; payload: Record<string, unknown> }> = [];
  forwardVaultEvents(e.vault, (event, payload) => sent.push({ event, payload: payload as Record<string, unknown> }));
  registerVaultRoutes(app, {
    db: e.db,
    vault: e.vault,
    sessionInfo: (id) => SESSIONS[id],
    ...extra,
  });
  t.after(async () => {
    await app.close();
    e.cleanup();
  });
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: `/api/vault${url}`, payload });
    return { status: res.statusCode, body: res.json() };
  };
  return { ...e, call, sent };
}

const one = (id: string) => `/notes/${encodeURIComponent(id)}`;

test('external edits keep the preceding revision even during a rapid stream', async (t) => {
  const e = await env(t);
  const write = (body: string, gap: number) => {
    e.clock.now += gap;
    e.put('PERSONAL/Notes/r.md', doc({ id: 'r' }, body));
    e.vault.reconcile();
  };
  write('v1', 0);
  write('v2', 60_000);
  write('v3', 60_000);
  assert.equal(e.vault.revisions('r').length, 3);
  write('v4', 2_000);
  write('v5', 2_000);
  assert.deepEqual(e.vault.revisions('r').map((r) => r.version), [5, 4, 3, 2, 1]);
  assert.equal(e.vault.revision('r', 5).markdown, 'v5');
});

test('retention: all for 30 days, then daily, capped; approved proposals keep all', async (t) => {
  const e = await env(t);
  const make = (title: string) =>
    e.vault.create({ title, folder: '', domain: 'PERSONAL', isProposal: true }).id;
  const [a, b] = [make('a'), make('b')];
  for (let v = 1; v <= 205; v++) {
    e.clock.now += 1000;
    e.vault.save(a, v, `a${v}`);
    e.vault.save(b, v, `b${v}`);
  }
  e.vault.setStatus(b, 'approved', 206);
  const count = (id: string) =>
    (e.db.db.prepare('SELECT COUNT(*) AS c FROM vault_note_revisions WHERE note_id = ?').get(id) as { c: number }).c;
  e.vault.prune();
  assert.deepEqual([count(a), count(b)], [200, 206]);
  e.clock.now += 40 * 86_400_000;
  e.vault.prune();
  assert.equal(count(a), 1);
  assert.equal(e.vault.revisions(a)[0].version, 206);
});

test('reviewing adds no version or history entry', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Steady', domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
  const history = e.vault.revisions(n.id).map((r) => [r.version, r.source]);
  for (const status of ['changes_requested', 'rejected', 'approved'] as const) {
    assert.equal(e.vault.setStatus(n.id, status, 1).version, 1, status);
  }
  assert.deepEqual(e.vault.revisions(n.id).map((r) => [r.version, r.source]), history);
});

test('create, read, save, stale save, status, revisions', async (t) => {
  const e = await env(t);
  const created = await e.call('POST', '/notes', {
    title: 'PIN lock!',
    folder: 'Proposals',
    domain: 'PERSONAL',
    isProposal: true,
    sessionId: 's1',
  });
  assert.equal(created.status, 200);
  const note = created.body.note;
  assert.deepEqual(
    [note.id, note.relPath, note.status, note.version, note.projectId, note.sessionIds],
    ['pin-lock', 'PERSONAL/Wiki/Projects/Project One/proposals/pin-lock.md', 'review', 1, 'p1', ['s1']]
  );
  const old = await e.call('GET', one('PERSONAL/Proposals/pin-lock.md'));
  assert.equal(old.body.note.id, note.id);
  assert.equal((await e.call('GET', one('PERSONAL/Proposals/pin-lock.md') + '?sessionId=w1')).status, 403);

  const saved = await e.call('PUT', one(note.id), { baseVersion: 1, markdown: '# PIN lock!\n\nmore' });
  assert.equal(saved.body.note.version, 2);
  const stale = await e.call('PUT', one(note.id), { baseVersion: 1, markdown: 'clobber' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.current.version, 2);
  assert.equal(stale.body.current.markdown, '# PIN lock!\n\nmore');

  const approved = await e.call('POST', `${one(note.id)}/decision`, { baseVersion: 2, status: 'approved' });
  assert.equal(approved.body.note.status, 'approved');
  // The text did not change, so neither did the version.
  assert.equal(approved.body.note.version, 2);
  assert.match(e.read(note.relPath), /status: "approved"/);
  assert.equal((await e.call('POST', `${one(note.id)}/decision`, { baseVersion: 1, status: 'draft' })).status, 409);
  assert.equal((await e.call('POST', `${one(note.id)}/decision`, { status: 'bogus' })).status, 400);

  const revisions = (await e.call('GET', `${one(note.id)}/revisions`)).body.revisions;
  assert.deepEqual(revisions.map((r: { version: number; source: string }) => [r.version, r.source]), [
    [2, 'ui'],
    [1, 'ui'],
  ]);
  assert.equal((await e.call('GET', `${one(note.id)}/revisions/1`)).body.markdown, '# PIN lock!');
  assert.equal((await e.call('GET', `${one(note.id)}/revisions/9`)).status, 404);
  assert.equal((await e.call('GET', '/notes/none')).status, 404);
  assert.equal((await e.call('GET', '/tree')).status, 400);
  const cross = { title: 'x', folder: '', domain: 'WORK', isProposal: false, sessionId: 's1' };
  assert.equal((await e.call('POST', '/notes', cross)).status, 400);

  const event = e.sent.filter((m) => m.event === 'vault:updated').at(-1)!.payload;
  assert.deepEqual(
    [event.id, event.version, event.domain, event.sessionIds, event.markdown],
    [note.id, 2, 'PERSONAL', ['s1'], undefined]
  );
});

test('a disk change racing a save wins: 409 and nothing is lost', async (t) => {
  const e = await env(t);
  e.put('PERSONAL/Notes/r.md', doc({ id: 'r' }, 'base'));
  e.vault.reconcile();
  e.put('PERSONAL/Notes/r.md', doc({ id: 'r' }, 'agent wrote this'));
  const res = await e.call('PUT', one('r'), { baseVersion: 1, markdown: 'mine' });
  assert.equal(res.status, 409);
  assert.equal(res.body.current.markdown, 'agent wrote this');
  assert.match(e.read('PERSONAL/Notes/r.md'), /agent wrote this/);
});

test('an agent rewrite of an approved proposal goes back to review and cannot self-approve', async (t) => {
  const e = await env(t);
  const agent = (body: string, status: string) => {
    e.clock.now += 60_000;
    e.put('PERSONAL/Proposals/q.md', doc({ id: 'q', status }, body));
    e.vault.reconcile();
  };
  agent('plan', 'review');
  e.vault.setStatus('q', 'approved', 1);
  // A frontmatter-only touch keeps the approval.
  e.put('PERSONAL/Proposals/q.md', e.read('PERSONAL/Proposals/q.md').replace('---\n\n', 'extra: 1\n---\n\n'));
  e.vault.reconcile();
  assert.equal(e.vault.detail('q').status, 'approved');

  agent('a different plan', 'approved');
  assert.equal(e.vault.detail('q').status, 'review');
  assert.match(e.read('PERSONAL/Proposals/q.md'), /status: "review"/);
  agent('yet another', 'approved');
  assert.equal(e.vault.detail('q').status, 'review');
  // The approved text is still there.
  assert.ok(e.vault.revisions('q').some((r) => e.vault.revision('q', r.version).markdown === 'plan'));
});

test('ids with slashes, long ids, deleted-then-saved, search, contract, rescan', async (t) => {
  const e = await env(t);
  const long = `PERSONAL/Notes/${'n'.repeat(150)}`;
  e.put(`${long}.md`, 'needle in body');
  assert.equal((await e.call('POST', '/rescan')).status, 200);
  assert.equal((await e.call('GET', one(long))).body.note.id, long);
  assert.deepEqual((await e.call('GET', '/search?domain=PERSONAL&q=NEEDLE')).body.ids, [long]);
  assert.equal((await e.call('GET', '/tree?domain=PERSONAL&sessionId=s1')).body.notes.length, 1);

  const fs = await import('node:fs');
  fs.rmSync(`${e.vaultDir}/${long}.md`);
  e.vault.reconcile();
  assert.equal((await e.call('POST', '/confirm-deletes', { domain: 'PERSONAL', ids: [long] })).status, 200);
  assert.equal(e.sent.at(-1)!.event, 'vault:deleted');
  assert.equal((await e.call('GET', one(long))).status, 404);
  assert.equal((await e.call('PUT', one(long), { baseVersion: 1, markdown: 'back' })).status, 200);
  assert.ok(e.has(`${long}.md`));

  const contract = (await e.call('GET', '/contract?sessionId=w1')).body.contract;
  assert.ok(contract.includes(`${e.vaultDir}/WORK/`));
  assert.equal((await e.call('GET', '/contract?sessionId=zz')).status, 404);
});

test('the legacy body still creates and updates', async (t) => {
  const e = await env(t);
  const body = { id: 'old view', folder: 'Learnings', title: 'Old', markdown: 'one' };
  const first = await e.call('POST', '/notes', body);
  assert.deepEqual([first.body.note.id, first.body.note.markdown, first.body.note.is_proposal], ['old-view', 'one', 0]);
  const second = await e.call('POST', '/notes', { ...body, markdown: 'two' });
  assert.equal(second.body.note.version, 2);
  assert.match(e.read('PERSONAL/Learnings/old-view.md'), /two/);
  assert.equal((await e.call('PATCH', '/notes/old-view/status', { status: 'approved' })).status, 200);
  assert.equal((await e.call('GET', '/notes')).body.notes.length, 1);
});

test('saving a deleted note never overwrites the note that took its path', async (t) => {
  const e = await env(t);
  e.put('PERSONAL/Notes/same.md', doc({ id: 'old' }, 'old'));
  e.vault.reconcile();
  const { renameSync, rmSync } = await import('node:fs');
  rmSync(`${e.vaultDir}/PERSONAL/Notes/same.md`);
  e.vault.reconcile();
  e.vault.confirmDeletes('PERSONAL', ['old']);
  e.put('PERSONAL/tmp.md', doc({ id: 'new' }, 'new'));
  e.vault.reconcile();
  renameSync(`${e.vaultDir}/PERSONAL/tmp.md`, `${e.vaultDir}/PERSONAL/Notes/same.md`);
  e.vault.reconcile();
  assert.equal(e.vault.detail('new').relPath, 'PERSONAL/Notes/same.md');
  const back = await e.call('PUT', one('old'), { baseVersion: 1, markdown: 'back again' });
  assert.equal(back.status, 200);
  assert.equal(back.body.note.relPath, 'PERSONAL/Notes/same-2.md');
  assert.match(e.read('PERSONAL/Notes/same.md'), /^new$/m);
  assert.match(e.read('PERSONAL/Notes/same-2.md'), /^back again$/m);
});

test('PUT recreates a note deleted on disk, also from a stale base version', async (t) => {
  const e = await env(t);
  const { rmSync } = await import('node:fs');
  e.put('PERSONAL/Notes/sub/gone.md', doc({ id: 'gone' }, 'one'));
  e.vault.reconcile();
  e.clock.now += 60_000;
  e.put('PERSONAL/Notes/sub/gone.md', doc({ id: 'gone' }, 'two'));
  e.vault.reconcile();
  rmSync(`${e.vaultDir}/PERSONAL/Notes/sub`, { recursive: true });
  e.vault.reconcile();
  e.vault.confirmDeletes('PERSONAL', ['gone']);
  const res = await e.call('PUT', one('gone'), { baseVersion: 1, markdown: 'mine' });
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.note.version, res.body.note.relPath], [3, 'PERSONAL/Notes/sub/gone.md']);
  assert.match(e.read('PERSONAL/Notes/sub/gone.md'), /^mine$/m);
  assert.equal(e.vault.revision('gone', 2).markdown, 'two');
});

test('a disk ingest never approves; only the decision endpoint does', async (t) => {
  const e = await env(t);
  const write = (rel: string, id: string, status: string, body: string) => {
    e.clock.now += 60_000;
    e.put(rel, doc({ id, status }, body));
    e.vault.reconcile();
  };
  const check = (id: string, rel: string, status: string) => {
    assert.equal(e.vault.detail(id).status, status, `${id} in the index`);
    assert.match(e.read(rel), new RegExp(`^status: "${status}"$`, 'm'), `${id} in the file`);
  };
  // New files.
  write('PERSONAL/Proposals/new.md', 'new', 'approved', 'x');
  check('new', 'PERSONAL/Proposals/new.md', 'review');
  write('PERSONAL/Notes/note.md', 'note', 'approved', 'x');
  check('note', 'PERSONAL/Notes/note.md', 'review');
  // Frontmatter-only and body edits of an existing note.
  write('PERSONAL/Proposals/p.md', 'p', 'changes_requested', 'x');
  check('p', 'PERSONAL/Proposals/p.md', 'review');
  e.vault.setStatus('p', 'changes_requested', 1);
  write('PERSONAL/Proposals/p.md', 'p', 'approved', 'x');
  check('p', 'PERSONAL/Proposals/p.md', 'changes_requested');
  write('PERSONAL/Proposals/p.md', 'p', 'approved', 'y');
  check('p', 'PERSONAL/Proposals/p.md', 'review');
  // Once approved, frontmatter-only rewrites keep it and a body change drops it.
  // Nobody to act on it yet.
  assert.equal((await e.call('POST', `${one('p')}/decision`, { baseVersion: 2, status: 'approved' })).status, 409);
  e.vault.link('p', 's1', 'created');
  await e.call('POST', `${one('p')}/decision`, { baseVersion: 2, status: 'approved' });
  // Linking a project session files the proposal under that project.
  const filed = e.vault.detail('p').relPath!;
  assert.equal(filed, 'PERSONAL/Wiki/Projects/Project One/proposals/p.md');
  write(filed, 'p', 'draft', 'y');
  check('p', filed, 'approved');
  write(filed, 'p', 'approved', 'z');
  check('p', filed, 'review');
  // The old POST body cannot approve either.
  const legacy = { id: 'leg', folder: 'Proposals', title: 'L', isProposal: true, status: 'approved', markdown: 'm' };
  assert.equal((await e.call('POST', '/notes', legacy)).body.note.status, 'review');
  assert.equal((await e.call('POST', '/notes', legacy)).body.note.status, 'review');
});

test('search is a case-insensitive substring match, so wikilink prefixes work', async (t) => {
  const e = await env(t);
  e.put('PERSONAL/Notes/a.md', doc({ id: 'a' }, 'see [[some-id]] and [[Some Title|alias]]'));
  e.put('PERSONAL/Notes/b.md', doc({ id: 'b' }, 'some-id without brackets'));
  e.vault.reconcile();
  const search = async (q: string) =>
    (await e.call('GET', `/search?${new URLSearchParams({ domain: 'PERSONAL', q })}`)).body.ids;
  for (const q of ['[[some-id', '[[SOME-ID', '[[Some Title', '[[some title']) assert.deepEqual(await search(q), ['a'], q);
  assert.deepEqual(await search('[[nothing'), []);
});

test('folder lifecycle includes empty directories and broadcasts reloads', async (t) => {
  const e = await env(t);
  const domain = 'PERSONAL';
  const folder = 'Research/Empty';
  assert.deepEqual((await e.call('POST', '/folders', { domain, folder })).body, { folder });
  const tree = (await e.call('GET', '/tree?domain=PERSONAL')).body;
  assert.deepEqual(tree, { syncRunning: false, pendingDeletes: [], deleted: [], notes: [], archived: [], folders: ['Notes', 'Proposals', 'Research', folder, 'Wiki'] });
  assert.equal((await e.call('DELETE', '/folders', { domain, folder: 'Research' })).status, 409);
  assert.deepEqual((await e.call('PATCH', '/folders', { domain, from: folder, to: 'Moved' })).body, { folder: 'Moved' });
  assert.deepEqual((await e.call('DELETE', '/folders', { domain, folder: 'Moved' })).body, { ok: true });
  assert.deepEqual(e.sent, Array(3).fill({ event: 'vault:folders', payload: { domain } }));
  assert.ok(!e.vault.tree('WORK').folders.includes('Research'));
});

test('move and recursive rename keep proposal identity through watcher replay', async (t) => {
  const e = await env(t);
  const domain = 'PERSONAL';
  e.put('PERSONAL/Proposals/a.md', doc({ id: 'a', folder: 'Proposals', custom: 'keep' }, 'body'));
  e.vault.reconcile();
  const before = e.vault.detail('a');
  const history = e.vault.revisions('a');
  const folder = 'Research/Deep';
  const move = '/notes/a/move';
  assert.equal((await e.call('PATCH', move, { folder, baseVersion: 0 })).status, 409);
  assert.equal((await e.call('PATCH', move, { folder, domain: 'WORK' })).status, 403);
  const moved = await e.call('PATCH', move, { folder, baseVersion: before.version });
  assert.deepEqual(moved.body, { ...before, folder, relPath: 'PERSONAL/Research/Deep/a.md' });
  assert.equal((await e.call('PATCH', '/folders', { domain, from: 'Research', to: 'New' })).status, 200);
  const relPath = 'PERSONAL/New/Deep/a.md';
  assert.doesNotMatch(e.read(relPath), /^folder:/m);
  assert.match(e.read(relPath), /custom: "keep"/);
  const count = e.sent.length;
  e.vault.ingestChanged([before.relPath, moved.body.relPath, 'PERSONAL/Research', 'PERSONAL/New']);
  e.vault.reconcile();
  assert.equal(e.sent.length, count);
  assert.deepEqual(e.vault.detail('a'), { ...before, relPath, folder: 'New/Deep' });
  assert.deepEqual(e.vault.revisions('a'), history);
  e.vault.archive('a');
  assert.equal((await e.call('PATCH', move, { folder })).status, 409);
});

test('moves a top-level folder and its nested notes into and out of Wiki within one domain', async (t) => {
  const e = await env(t);
  const domain = 'PERSONAL';
  const original = 'PERSONAL/Learnings/Docker/index.md';
  e.put(original, doc({ id: 'docker', project_id: 'p1', custom: 'keep' }, 'Docker notes'));
  e.put('PERSONAL/Learnings/Niu/runbook.md', doc({ id: 'niu' }, 'Niu notes'));
  e.put('WORK/Learnings/Docker/index.md', doc({ id: 'work-docker' }, 'Work notes'));
  e.vault.reconcile();
  const before = e.vault.detail('docker');
  const history = e.vault.revisions('docker');
  const rename = (from: string, to: string) => e.call('PATCH', '/folders', { domain, from, to });
  assert.deepEqual((await rename('Learnings', 'Wiki/Learnings')).body, { folder: 'Wiki/Learnings' });
  const moved = 'PERSONAL/Wiki/Learnings/Docker/index.md';
  assert.equal(e.has(original), false);
  assert.equal(e.has('PERSONAL/Wiki/Learnings/Niu/runbook.md'), true);
  assert.equal(e.has('WORK/Learnings/Docker/index.md'), true);
  assert.equal(e.vault.tree('WORK').folders.includes('Wiki/Learnings'), false);
  assert.equal(e.vault.tree('PERSONAL').folders.includes('Wiki/Learnings/Niu'), true);
  assert.match(e.read(moved), /custom: "keep"/);
  assert.deepEqual(e.vault.detail('docker'), { ...before, relPath: moved, folder: 'Wiki/Learnings/Docker' });
  assert.deepEqual(e.vault.revisions('docker'), history);
  assert.deepEqual(e.vault.wikiPages(PROJECTS.p1), []);
  assert.deepEqual(e.vault.migrateProjectProposals(), { moved: 0 });

  const move = (folder: string, dest = domain) => e.call('PATCH', '/notes/docker/move', { folder, domain: dest });
  assert.equal((await move('Wiki/Learnings/Niu', 'WORK')).status, 403);
  for (const folder of ['Wiki', 'Wiki/Projects', 'Wiki/Projects/Another']) {
    assert.equal((await move(folder)).status, 403);
  }
  assert.equal((await move('Notes')).status, 200);
  assert.equal((await move('Wiki/Learnings/Niu')).body.relPath, 'PERSONAL/Wiki/Learnings/Niu/index.md');
  assert.equal((await rename('Wiki/Learnings', 'Wiki/Study')).status, 200);
  assert.equal((await rename('Wiki/Study', 'Study')).status, 200);
  assert.equal(e.vault.detail('docker').relPath, 'PERSONAL/Study/Niu/index.md');
});

test('creates and deletes Wiki user folders and reserves Projects under Wiki', async (t) => {
  const e = await env(t);
  const domain = 'PERSONAL';
  const create = (folder: string) => e.call('POST', '/folders', { domain, folder });
  const rename = (from: string, to: string) => e.call('PATCH', '/folders', { domain, from, to });
  const remove = (folder: string) => e.call('DELETE', '/folders', { domain, folder });
  const reserved = await create('Wiki/projects');
  assert.equal(reserved.status, 403);
  assert.match(reserved.body.error, /Projects is reserved under Wiki/);
  assert.equal((await create('Wiki/Projects/New')).status, 403);
  assert.equal((await create('Wiki')).status, 403);
  assert.deepEqual((await create('Wiki/References/Projects')).body, { folder: 'Wiki/References/Projects' });
  assert.match((await rename('Wiki/References', 'Wiki/Projects')).body.error, /Projects is reserved under Wiki/);
  assert.equal((await rename('Wiki/References', 'Wiki')).status, 403);
  assert.equal((await remove('Wiki/References')).status, 409);
  assert.equal((await remove('Wiki/References/Projects')).status, 200);
  assert.equal((await remove('Wiki/References')).status, 200);
});

test('session API writes normal notes in Wiki user folders and refuses managed pages and filed proposals', async (t) => {
  const e = await env(t);
  const { domain } = PROJECTS.p1;
  const sessionId = 's1';
  const wiki = e.vault.saveWiki(PROJECTS.p1, null, '# Project');
  const proposal = e.vault.create({ title: 'Plan', folder: 'Proposals', domain, sessionId, isProposal: true });
  const save = (id: string, baseVersion: number) =>
    e.call('PUT', `${one(id)}?sessionId=${sessionId}`, { markdown: 'Updated', baseVersion });

  for (const folder of ['Wiki', 'Wiki/Projects', 'Wiki/Projects/Project One']) {
    assert.equal((await e.call('POST', '/notes', { title: 'Denied', domain, sessionId, folder })).status, 403);
  }
  assert.equal((await save(wiki.id, wiki.version)).status, 403);
  assert.equal((await save(proposal.id, proposal.version)).status, 403);
  assert.equal((await e.call('PATCH', `${one(proposal.id)}/move`, { domain, folder: 'Wiki/References' })).status, 403);
  assert.equal((await e.call('PUT', one(wiki.id), { markdown: '# Project\n\nManual note', baseVersion: wiki.version })).status, 200);

  const created = await e.call('POST', '/notes', { title: 'Reference', domain, sessionId, folder: 'Wiki/References' });
  assert.equal(created.status, 200);
  const reference = created.body.note;
  assert.equal(reference.relPath, 'PERSONAL/Wiki/References/reference.md');
  assert.equal(reference.isProposal, false);
  assert.equal((await save(reference.id, reference.version)).body.note.markdown, 'Updated');
});

test('folder protections, symlinks and unassigned isolation', async (t) => {
  const e = await env(t);
  const domain = 'PERSONAL';
  fs.symlinkSync(e.vaultDir + '/WORK', e.vaultDir + '/PERSONAL/link');
  for (const folder of ['../x', 'a/.hidden', '/abs', 'a//b', 'Archive/sub', 'bad:name', 'link/test']) {
    assert.ok([400, 403].includes((await e.call('POST', '/folders', { domain, folder })).status));
  }
  for (const folder of ['Notes', 'Proposals', 'Archive', 'Unsorted', 'Wiki', 'Wiki/Projects', 'Wiki/Projects/Project']) {
    assert.equal((await e.call('DELETE', '/folders', { domain, folder })).status, 403);
    assert.equal((await e.call('PATCH', '/folders', { domain, from: folder, to: 'Other' })).status, 403);
  }
  e.put('loose.md', doc({ id: 'loose' }, 'body'));
  e.vault.reconcile();
  const move = (domain?: string) => e.call('PATCH', '/notes/loose/move', { domain, folder: 'Notes' });
  assert.equal((await move()).status, 400);
  assert.equal((await move('WORK')).status, 403);
  assert.equal((await move(domain)).body.domain, domain);
  assert.match(e.read('PERSONAL/Notes/loose.md'), /domain: "PERSONAL"/);
});

test('a failed subtree rename rolls back paths, hashes and earlier header edits', async (t) => {
  const e = await env(t);
  const raw = doc({ id: 'a', folder: 'Old' }, 'body');
  e.put('PERSONAL/Old/a.md', raw);
  e.put('PERSONAL/Old/sub/b.md', '# B');
  e.vault.reconcile();
  const indexed = e.read('PERSONAL/Old/a.md');
  const rows = e.rows();
  const write = e.vault.store.write.bind(e.vault.store);
  e.vault.store.write = (rel, ...rest) => !rel.endsWith('/b.md') && write(rel, ...rest);
  const result = await e.call('PATCH', '/folders', { domain: 'PERSONAL', from: 'Old', to: 'New' });
  assert.equal(result.status, 409);
  assert.deepEqual(e.rows(), rows);
  assert.equal(e.read('PERSONAL/Old/a.md'), indexed);
  assert.ok(!e.has('PERSONAL/New'));
});

test('search mode=lines returns snippets, line numbers, AND of terms, domain isolation and archive filtering', async (t) => {
  const e = await env(t);
  e.put(
    'PERSONAL/Notes/a.md',
    doc(
      { id: 'a', title: 'Alpha Note', domain: 'PERSONAL' },
      [
        'first line alpha',
        'second line beta',
        'third line alpha beta',
        'fourth line alpha',
        'fifth line alpha',
        'sixth line alpha',
      ].join('\n')
    )
  );
  e.put(
    'PERSONAL/Notes/b.md',
    doc({ id: 'b', title: 'Beta Only', domain: 'PERSONAL' }, 'only beta here\nno first word')
  );
  e.put(
    'PERSONAL/Notes/c.md',
    doc({ id: 'c', title: 'Case Note', domain: 'PERSONAL' }, 'lowercase needle\nUpperCase Needle')
  );
  e.put(
    'WORK/Notes/w.md',
    doc({ id: 'w', title: 'Work Secret', domain: 'WORK' }, 'alpha beta secret work line')
  );
  e.put(
    'PERSONAL/Archive/Notes/arch.md',
    doc({ id: 'arch', title: 'Archived Note', domain: 'PERSONAL' }, 'alpha beta archived line')
  );
  e.vault.reconcile();

  const searchLines = async (domain: string, q: string, archived = false) => {
    const params = new URLSearchParams({ domain, q, mode: 'lines', ...(archived ? { archived: '1' } : {}) });
    const res = await e.call('GET', `/search?${params}`);
    assert.equal(res.status, 200);
    return res.body.hits as Array<{ id: string; line: number; snippet: string }>;
  };

  // AND of terms: only 'a' has both alpha and beta; 'w' is WORK, 'arch' is archived, 'b' lacks alpha.
  const both = await searchLines('PERSONAL', 'alpha beta');
  assert.ok(both.every((h) => h.id === 'a'), `expected only 'a', got ${JSON.stringify(both)}`);
  assert.equal(both.length, 3);
  assert.deepEqual(
    both.map((h) => h.line),
    [1, 2, 3]
  );
  assert.ok(both.some((h) => h.line === 3 && h.snippet.includes('third line alpha beta')));

  // Cap of 3 lines per note even when 5 lines match
  const capped = await searchLines('PERSONAL', 'alpha');
  const aHits = capped.filter((h) => h.id === 'a');
  assert.equal(aHits.length, 3);

  // Smart case: uppercase letter forces case-sensitive match
  const insensitive = await searchLines('PERSONAL', 'needle');
  assert.equal(insensitive.filter((h) => h.id === 'c').length, 2);
  const sensitive = await searchLines('PERSONAL', 'Needle');
  assert.deepEqual(sensitive, [{ id: 'c', line: 2, snippet: 'UpperCase Needle' }]);

  // Domain scoping: WORK query sees 'w' and never 'a'
  const workHits = await searchLines('WORK', 'alpha beta');
  assert.deepEqual(workHits, [{ id: 'w', line: 1, snippet: 'alpha beta secret work line' }]);

  // Archived excluded by default, included with archived=1
  const withArchived = await searchLines('PERSONAL', 'alpha beta', true);
  assert.ok(withArchived.some((h) => h.id === 'arch' && h.line === 1 && h.snippet.includes('archived line')));
  assert.ok(!withArchived.some((h) => h.id === 'w'));
});

test('autosave retains the integer revision, replaces only today, rejects stale tabs and promotes unchanged text', async (t) => {
  const e = await env(t);
  e.clock.now = new Date(2026, 11, 14, 23, 59).getTime();
  const n = e.vault.create({ title: 'Daily', domain: 'PERSONAL', folder: 'Notes', isProposal: false, markdown: 'initial' });
  const url = one(n.id);
  const save = (baseText: string, markdown: string, autosave = true) =>
    e.call('PUT', url, { baseVersion: 1, markdown, baseText, autosave, baseHash: e.vault.detail(n.id).textHash });
  const first = (await save('initial', 'one')).body.note;
  assert.deepEqual([first.version, first.autosaveStamp], [1, '261214']);
  assert.doesNotMatch(e.read(first.relPath), /^autosave_stamp:/m);
  e.vault.reconcile();
  assert.equal((await save('one', 'two')).status, 200);
  for (const automatic of [true, false]) {
    const stale = await save('one', 'clobber', automatic);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.current.markdown, 'two');
  }
  assert.equal((await e.call('PUT', url, { baseVersion: 1, markdown: 'legacy' })).status, 409);
  e.clock.now += 120_000;
  assert.equal((await save('two', 'three')).body.note.autosaveStamp, '261215');
  assert.deepEqual(e.vault.revisions(n.id).map(r => r.autosaveStamp), ['261215', '261214', null]);
  for (const [key, text] of [['1', 'initial'], ['1.261214', 'two'], ['1.261215', 'three']]) {
    assert.equal((await e.call('GET', url + '/revisions/' + key)).body.markdown, text);
  }
  e.clock.now += 40 * 86_400_000;
  e.vault.prune();
  assert.equal(e.vault.revision(n.id, 1).markdown, 'initial');
  const promoted = (await save('three', 'three', false)).body.note;
  assert.deepEqual([promoted.version, promoted.autosaveStamp], [2, null]);
  assert.doesNotMatch(e.read(first.relPath), /autosave_stamp/);
});

test('status and disk changes clear stamps, approved, conflicted, archived and missing notes refuse autosave', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Guard', domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
  const auto = (baseVersion: number, baseText: string) =>
    e.call('PUT', one(n.id), { baseVersion, baseText, markdown: 'changed', autosave: true });
  assert.equal((await auto(1, n.markdown)).status, 200);
  assert.throws(() => e.vault.setStatus(n.id, 'approved', 1, 'stale'), /changed/);
  const approved = e.vault.setStatus(n.id, 'approved', 1, e.vault.detail(n.id).textHash);
  // Approving keeps the version and its date.
  assert.equal(approved.version, 1);
  assert.match(String(approved.autosaveStamp), /^\d{6}$/);
  assert.equal((await auto(1, 'changed')).status, 409);
  e.vault.setStatus(n.id, 'review', 1, approved.textHash);
  // Autosaving after a review must not rewrite the reviewed text, so it takes the next version.
  const next = e.vault.save(n.id, 1, 'daily', { autosave: true, baseHash: approved.textHash });
  assert.deepEqual([next.version, next.autosaveStamp], [2, null]);
  assert.equal(e.vault.revision(n.id, `1.${approved.autosaveStamp}`).markdown, 'changed');
  assert.equal(e.vault.save(n.id, 2, 'daily 2', { autosave: true, baseText: 'daily' }).version, 2);
  e.put(n.rel_path!, e.read(n.rel_path!).replace('daily 2', 'external'));
  e.vault.reconcile();
  const disk = e.vault.detail(n.id);
  assert.deepEqual([disk.version, disk.autosaveStamp], [3, null]);
  assert.doesNotMatch(e.read(n.rel_path!), /autosave_stamp/);
  e.db.db.prepare('UPDATE vault_notes SET conflict = 1 WHERE id = ?').run(n.id);
  assert.equal((await auto(3, 'external')).status, 409);
  e.db.db.prepare('UPDATE vault_notes SET conflict = 0 WHERE id = ?').run(n.id);
  e.vault.archive(n.id, 3);
  assert.equal((await auto(3, 'external')).status, 409);
  const restored = e.vault.restore(n.id);
  fs.unlinkSync(e.vaultDir + '/' + restored.relPath);
  assert.equal((await auto(3, 'external')).status, 404);
  assert.equal(e.has(restored.relPath), false);
});

test('stamped writes require the matching hash, including approval and legacy saves', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Hash', folder: 'Proposals', isProposal: true, domain: 'PERSONAL', sessionId: 's1' });
  const url = one(n.id);
  const put = (markdown: string, baseHash?: string) =>
    e.call('PUT', url, { markdown, baseVersion: 1, baseHash, autosave: true });
  const first = (await put('one', e.vault.detail(n.id).textHash)).body.note;
  const second = (await put('two', first.textHash)).body.note;
  assert.ok(second.updatedAt > first.updatedAt);
  const approve = (baseHash?: string) =>
    e.call('POST', url + '/decision', { baseHash, baseVersion: 1, status: 'approved' });
  for (const baseHash of [undefined, first.textHash]) {
    assert.equal((await approve(baseHash)).status, 409);
    assert.equal((await put('overwrite', baseHash)).status, 409);
    assert.equal((await e.call('PUT', url, { baseVersion: 1, baseText: 'two', baseHash, markdown: 'overwrite' })).status, 409);
    assert.equal((await e.call('POST', '/notes', { id: n.id, title: n.title, baseHash, baseText: 'two', markdown: 'overwrite' })).status, 409);
  }
  assert.equal((await approve(second.textHash)).body.note.status, 'approved');
});

test('replacement autosaves update the same daily revision and respect autosave guards', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Restore', folder: 'Notes', domain: 'PERSONAL', isProposal: false });
  const daily = e.vault.save(n.id, 1, 'today', { autosave: true, baseText: n.markdown });
  const replace = () => e.call('PUT', one(n.id), {
    markdown: 'restored and edited', baseVersion: 1, baseHash: daily.textHash, autosave: true, promote: true,
  });
  e.db.db.prepare('UPDATE vault_notes SET conflict = 1 WHERE id = ?').run(n.id);
  assert.equal((await replace()).status, 409);
  e.db.db.prepare('UPDATE vault_notes SET conflict = 0 WHERE id = ?').run(n.id);
  const next = (await replace()).body.note;
  assert.deepEqual([next.version, next.autosaveStamp], [1, daily.autosaveStamp]);
  assert.equal(e.vault.revision(n.id, '1.' + daily.autosaveStamp).markdown, 'restored and edited');
});

test('editing a restored draft at v3 autosaves twice under v3 before manual v4', async (t) => {
  const e = await env(t);
  e.clock.now = new Date(2026, 11, 14, 12).getTime();
  const { id } = e.vault.create({ title: 'Draft', folder: 'Notes', domain: 'PERSONAL', isProposal: false });
  e.vault.save(id, 1, 'second');
  e.vault.save(id, 2, 'third');
  const save = async (markdown: string, autosave: boolean, promote = false) => {
    const base = e.vault.detail(id);
    const res = await e.call('PUT', one(id), {
      baseVersion: base.version, baseHash: base.textHash, markdown, autosave, promote,
    });
    assert.equal(res.status, 200);
    e.vault.reconcile();
    return [res.body.note.version, res.body.note.autosaveStamp];
  };
  // Older clients send promote on the first edit after Restore or Keep mine.
  const first = await save('second edited', true, true);
  const second = await save('second edited again', true);
  assert.deepEqual([first, second], [[3, '261214'], [3, '261214']]);
  assert.equal(e.vault.revision(id, 3).markdown, 'third');
  assert.equal(e.vault.revision(id, '3.261214').markdown, 'second edited again');
  assert.deepEqual(await save('second edited again', false), [4, null]);
});

test('a decision given in chat updates the proposal, only for the version seen and the same domain', async (t) => {
  const e = await env(t);
  const { id, version } = e.vault.create({ title: 'plan', folder: '', domain: 'PERSONAL', isProposal: true });
  const decide = (body: object, note = id) => e.call('POST', `${one(note)}/decision`, body);
  const ok = { sessionId: 's1', decision: 'approved', baseVersion: version };
  assert.equal((await decide({ ...ok, decision: 'draft' })).status, 400);
  assert.equal((await decide({ ...ok, baseVersion: undefined })).status, 400);
  assert.equal((await decide({ ...ok, baseVersion: version + 1 })).status, 409);
  assert.equal((await decide({ ...ok, sessionId: 'w1' })).status, 404);
  assert.equal((await decide({ ...ok, sessionId: 'nope' })).status, 404);
  assert.equal((await decide(ok)).body.note.status, 'approved');
  assert.equal((await decide({ ...ok, decision: 'rejected' })).body.note.status, 'rejected');
  const plain = e.vault.create({ title: 'memo', folder: '', domain: 'PERSONAL', isProposal: false });
  assert.equal((await decide({ ...ok, baseVersion: plain.version }, plain.id)).status, 409);
});

test('request changes and reject pass the typed details to the session once per change', async (t) => {
  const calls: unknown[][] = [];
  const e = await env(t, { onFeedback: async (n, verdict, text) => (calls.push([n.id, verdict, text]), 'Told the lead.') });
  const created = await e.call('POST', '/notes', { title: 'Plan', folder: 'Proposals', domain: 'PERSONAL', isProposal: true, sessionId: 's1' });
  const id = created.body.note.id;
  const url = `/notes/${encodeURIComponent(id)}/decision`;
  const first = await e.call('POST', url, { baseVersion: 1, status: 'changes_requested', feedback: 'Split\nphase 1' });
  assert.equal(first.status, 200);
  assert.equal(first.body.notice, 'Told the lead.');
  await e.call('POST', url, { baseVersion: 1, status: 'changes_requested', feedback: 'again' });
  await e.call('POST', url, { baseVersion: 1, status: 'rejected' });
  assert.deepEqual(calls, [[id, 'changes_requested', 'Split phase 1'], [id, 'rejected', '']]);
});

test('proposal decisions require a version and cannot use PATCH or legacy saves', async (t) => {
  const e = await env(t);
  const { id } = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: '', isProposal: true });
  const status = 'rejected';
  assert.throws(() => e.vault.setStatus(id, status), { statusCode: 400 });
  assert.equal((await e.call('PATCH', one(id) + '/status', { status, baseVersion: 1 })).status, 400);
  for (const baseVersion of [undefined, null, '1', 1.5]) {
    assert.equal((await e.call('POST', one(id) + '/decision', { status, baseVersion })).status, 400);
  }
  const saved = e.vault.legacySave({ id, title: 'Plan', status });
  assert.equal(saved.status, 'review');
  e.vault.setStatus(id, 'changes_requested', saved.version);
  assert.equal(e.vault.save(id, saved.version, 'revised').status, 'review');
});

test('LiveSync conflict survives an omitted file, heartbeat loss and subsequent scans', async (t) => {
  const e = await env(t);
  const n = e.vault.create({ title: 'Conflict', domain: 'PERSONAL', folder: '', isProposal: false });
  for (let i = 0; i < 5; i++) e.vault.create({ title: 'Other ' + i, domain: 'PERSONAL', folder: '', isProposal: false });
  const domain = 'PERSONAL';
  const conflicts = [n.rel_path!];
  assert.equal((await e.call('POST', '/livesync', { domain: 'WORK', running: true, conflicts })).status, 400);
  assert.equal((await e.call('POST', '/livesync', { domain, running: true, conflicts })).status, 200);
  assert.equal(e.vault.tree(domain).syncRunning, true);
  fs.unlinkSync(e.vaultDir + '/' + n.rel_path);
  e.clock.now += 100_000;
  e.vault.reconcile();
  e.vault.init();
  assert.equal(e.vault.tree(domain).syncRunning, false);
  assert.equal(e.vault.detail(n.id).conflict, true);
  assert.equal(e.vault.detail(n.id).markdown, n.markdown);
  assert.deepEqual(e.vault.tree(domain).pendingDeletes, []);
  assert.equal((await e.call('POST', '/confirm-deletes', { domain, ids: [n.id] })).status, 409);
  assert.ok(!e.sent.some(event => event.event === 'vault:deleted'));
  await e.call('POST', '/livesync', { domain, running: true, conflicts: [], resolved: conflicts });
  e.vault.reconcile();
  assert.ok(e.vault.row(n.id)?.deleted_at);
});

test('session-bound routes reject foreign listing, search, reads, history and edits', async t => {
  const e = await env(t);
  const work = e.vault.create({ title: 'Confidential', folder: '', isProposal: false, domain: 'WORK' });
  const personal = e.vault.create({ title: 'Personal', folder: '', isProposal: false, domain: 'PERSONAL' });
  for (const [sessionId, foreign] of [['s1', work], ['w1', personal]] as const) {
    const query = '?sessionId=' + sessionId;
    const url = one(foreign.id);
    const read = sessionId === 'w1' ? 403 : 404;
    assert.equal((await e.call('GET', url + query)).status, read);
    assert.equal((await e.call('GET', url + '/revisions' + query)).status, read);
    assert.equal((await e.call('PUT', url + query, { baseVersion: 1, markdown: 'overwrite' })).status, 404);
    for (const endpoint of ['/tree', '/search']) {
      assert.equal((await e.call('GET', endpoint + query + '&domain=' + foreign.domain + '&q=x')).status, sessionId === 'w1' ? 403 : 400);
    }
    const list = (await e.call('GET', '/notes' + query)).body.notes;
    assert.equal(list.length, 1);
    assert.notEqual(list[0].domain, foreign.domain);
  }
});
