/** P1: files on disk reach the index. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseNote } from '../src/vault/frontmatter.js';
import { PROJECTS, doc, setup } from './vaultHelpers.js';

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

async function within(ms: number, check: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

test('a written file is listed after settling, also in a new folder and after rename-over', async (t) => {
  const e = env(t, { realTime: true, settleMs: 2000, quietMs: 60_000, project: id => PROJECTS[id] });
  e.vault.start();
  const old = 'PERSONAL/Proposals/fresh.md';
  e.put(old, doc({ id: 'fresh', title: 'Fresh', project_id: 'p1' }, 'one'));
  assert.ok(await within(4500, () => e.vault.tree('PERSONAL').notes.some((n) => n.id === 'fresh')));
  const note = e.vault.detail('fresh');
  assert.deepEqual(
    [note.folder, note.isProposal, note.status, note.domain],
    ['Wiki/Projects/Project One/proposals', true, 'review', 'PERSONAL']
  );
  assert.equal(e.has(old), false);

  const tmp = path.join(e.vaultDir, 'PERSONAL/Proposals/.tmp');
  fs.writeFileSync(tmp, doc({ id: 'fresh', title: 'Fresh' }, 'two'));
  fs.renameSync(tmp, path.join(e.vaultDir, old));
  assert.ok(await within(4500, () => e.vault.detail('fresh').markdown === 'two'));
  assert.equal(e.vault.detail('fresh').version, 2);
  assert.equal(e.has(old), false);
  assert.equal(e.rows().filter(row => row.is_proposal).length, 1);

  e.put('PERSONAL/New/deeper/n.md', '# Deep');
  assert.ok(await within(4500, () => e.rows().some((n) => n.title === 'Deep')));
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/New'), { recursive: true });
  assert.ok(await within(4500, () => e.vault.tree('PERSONAL').pendingDeletes.some((n) => n.title === 'Deep')));
});

test('a hub write is not ingested a second time', async (t) => {
  const e = env(t);
  e.vault.start();
  const note = e.vault.create({ title: 'Mine', folder: 'Notes', domain: 'PERSONAL', isProposal: false });
  e.events.length = 0;
  await new Promise((r) => setTimeout(r, 600));
  e.vault.reconcile();
  assert.equal(e.events.length, 0);
  assert.equal(e.vault.detail(note.id).version, 1);
  assert.equal(e.vault.revisions(note.id).length, 1);
});

test('equal basenames stay two notes and a hub save deletes neither', (t) => {
  const e = env(t, {
    files: { 'PERSONAL/A/design.md': '# A', 'PERSONAL/B/design.md': '# B' },
  });
  assert.deepEqual(e.rows().map((n) => n.id).sort(), ['PERSONAL/A/design', 'PERSONAL/B/design']);
  e.vault.save('PERSONAL/A/design', 1, '# A2');
  assert.ok(e.has('PERSONAL/A/design.md') && e.has('PERSONAL/B/design.md'));
});

test('a move keeps id and history; a delete only soft-deletes', (t) => {
  const e = env(t, {
    files: {
      'PERSONAL/Notes/a.md': doc({ id: 'a', title: 'A' }, 'with id'),
      'PERSONAL/Notes/plain.md': 'no frontmatter',
    },
  });
  const move = (from: string, to: string) => {
    fs.mkdirSync(path.dirname(path.join(e.vaultDir, to)), { recursive: true });
    fs.renameSync(path.join(e.vaultDir, from), path.join(e.vaultDir, to));
    e.vault.ingestChanged([from, to]);
  };
  move('PERSONAL/Notes/a.md', 'PERSONAL/Archive/a2.md');
  move('PERSONAL/Notes/plain.md', 'PERSONAL/Archive/plain.md');
  assert.equal(e.vault.detail('a').relPath, 'PERSONAL/Archive/a2.md');
  assert.equal(e.vault.detail('PERSONAL/Notes/plain').relPath, 'PERSONAL/Archive/plain.md');
  assert.equal(e.rows().length, 2);
  assert.ok(!e.events.some((ev) => ev.type === 'deleted'));

  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/Archive/a2.md'));
  e.vault.reconcile();
  e.vault.confirmDeletes('PERSONAL', ['a']);
  assert.ok(e.db.getVaultNote('a')!.deleted_at);
  assert.ok(e.events.some((ev) => ev.type === 'deleted' && ev.id === 'a'));
  e.put('PERSONAL/Archive/a2.md', doc({ id: 'a', title: 'A' }, 'with id'));
  e.vault.reconcile();
  assert.equal(e.vault.tree('PERSONAL').deleted[0].cameBack, true);
  assert.equal(e.vault.restore('a').version, 1);
});

test('a missing vault does not delete every note', (t) => {
  const e = env(t, { files: { 'PERSONAL/Notes/a.md': 'x' } });
  fs.renameSync(e.vaultDir, `${e.vaultDir}.away`);
  e.vault.reconcile();
  assert.equal(e.rows().length, 1);
});

test('malformed frontmatter is still ingested, and unknown keys survive a save', (t) => {
  const e = env(t, {
    files: {
      'PERSONAL/Notes/bad.md': '---\ntitle "oops\n: ::\n---\nbody',
      'PERSONAL/Notes/open.md': '---\nnever closed\n# Heading',
      'PERSONAL/Notes/keys.md': '---\nid: keys\ncustom: keep me\ntags:\n  - x\n  - y\n---\nold',
    },
  });
  assert.equal(e.rows().length, 3);
  assert.ok(e.vault.detail('PERSONAL/Notes/open').headerError);
  assert.equal(e.vault.detail('PERSONAL/Notes/open').markdown, '');
  assert.equal(e.vault.detail('PERSONAL/Notes/bad').markdown, 'body');
  assert.deepEqual(e.vault.detail('keys').tags, ['x', 'y']);
  const before = e.read('PERSONAL/Notes/bad.md');
  e.vault.reconcile();
  assert.equal(e.read('PERSONAL/Notes/bad.md'), before);
  e.vault.save('keys', 1, 'new');
  assert.match(e.read('PERSONAL/Notes/keys.md'), /^custom: keep me$/m);
  assert.doesNotMatch(e.read('PERSONAL/Notes/keys.md'), /^title:/m);
});

test('watcher restores proposal status and kind without revising the text', (t) => {
  const e = env(t);
  const n = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
  const rel = n.rel_path!;
  const statuses = ['draft', 'review', 'changes_requested', 'approved', 'rejected'] as const;
  for (const status of statuses) {
    e.vault.setStatus(n.id, status, 1);
    const original = e.read(rel);
    for (const forged of [...statuses, 'evergreen', 'invalid', null]) {
      const edited = original.replace(/^status: .*\n/m, forged ? 'status: ' + forged + '\n' : '')
        .replace(/^is_proposal: true\n/m, forged ? 'is_proposal: false\n' : '');
      e.put(rel, edited);
      e.vault.ingestChanged([rel]);
      const current = e.vault.detail(n.id);
      assert.deepEqual([current.status, current.isProposal, current.version], [status, true, 1]);
      const { meta } = parseNote(e.read(rel));
      assert.deepEqual([meta.status, meta.is_proposal], [status, true]);
    }
  }
});

test('only approved and changes_requested proposals return to review on a body edit', (t) => {
  const e = env(t);
  for (const status of ['draft', 'review', 'changes_requested', 'approved', 'rejected'] as const) {
    const n = e.vault.create({ title: status, domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
    e.vault.setStatus(n.id, status, 1);
    e.put(n.rel_path!, e.read(n.rel_path!).replace('is_proposal: true', 'is_proposal: false') + 'revision');
    e.vault.reconcile();
    const expected = status === 'approved' || status === 'changes_requested' ? 'review' : status;
    assert.equal(e.vault.detail(n.id).status, expected);
    assert.match(e.read(n.rel_path!), new RegExp('^status: "' + expected + '"$', 'm'));
  }
});

test('Obsidian YAML keeps folded titles, quotes, property order, comments and CRLF on save', (t) => {
  const e = env(t);
  const rel = 'PERSONAL/Notes/yaml.md';
  const properties = [
    '# before', 'id: yaml', 'title: >-', '  A folded', '  title 🌙',
    "🔍 this is a very long property name: 'it''s here' # inline", 'aliases:', '  - Moon # nickname',
    'tags: one, two, three', 'cssclasses: [wide, green]', 'status: strange # state',
  ];
  e.put(rel, ['---', ...properties, '---', '', 'body', ''].join('\r\n'));
  e.vault.reconcile();
  const n = e.vault.detail('yaml');
  assert.equal(n.title, 'A folded title 🌙');
  assert.deepEqual(n.aliases, ['Moon', n.title]);
  assert.deepEqual(n.tags, ['one', 'two', 'three']);
  assert.equal(n.status, 'evergreen');
  assert.deepEqual(e.vault.search('PERSONAL', 'moon'), ['yaml']);
  e.vault.save(n.id, n.version, 'new');
  const raw = e.read(rel);
  assert.doesNotMatch(raw, /(?<!\r)\n/);
  assert.ok(raw.includes(properties.slice(0, 8).join('\r\n')));
  assert.match(raw, /cssclasses: \[wide, green\]\r\nstatus: "evergreen" # state/);
  const { meta, body } = parseNote(raw);
  assert.deepEqual(meta.aliases, n.aliases);
  assert.equal(meta['🔍 this is a very long property name'], "it's here");
  assert.equal(body, 'new');
  e.put(rel, raw.replace(/^tags: .*/m, 'tags:'));
  e.vault.reconcile();
  assert.deepEqual(e.vault.detail('yaml').tags, []);
  assert.deepEqual(parseNote(e.read(rel)).meta.tags, []);
});

test('a malformed edit is flagged, preserves the last good version and blocks overwrites until repaired', (t) => {
  const e = env(t);
  const n = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: 'Proposals', isProposal: true });
  const before = e.vault.setStatus(n.id, 'approved', 1);
  const good = e.read(before.relPath);
  for (const broken of ['---\nid: plan\n', '---\ntags: [oops\n---\npartial', '---\nid: x\nid: y\n---\npartial']) {
    e.put(before.relPath, broken);
    e.vault.reconcile();
    const { headerError, ...detail } = e.vault.detail(n.id);
    assert.ok(headerError);
    assert.deepEqual(detail, before);
    assert.throws(() => e.vault.save(n.id, 1, 'unsafe'), { statusCode: 409 });
    assert.equal(e.read(before.relPath), broken);
  }
  e.put(before.relPath, good.replace(/^tags:.*/m, 'tags: [changed]'));
  e.vault.reconcile();
  assert.equal(e.vault.detail(n.id).headerError, undefined);
  assert.equal(e.vault.detail(n.id).status, 'approved');
  e.put(before.relPath, e.read(before.relPath).replace(/^title:.*/m, 'title: Revised'));
  e.vault.reconcile();
  assert.equal(e.vault.detail(n.id).status, 'review');
});

test('hub fields resist edits, copies get durable unique ids and case collisions are refused', (t) => {
  const e = env(t);
  const rel = 'PERSONAL/Proposals/a.md';
  e.put(rel, doc({ id: 'a', author: 'writer', session_id: 's1', project_id: 'p1', title: 'A' }, 'original'));
  e.vault.reconcile();
  const before = e.vault.setStatus('a', 'approved', 1);
  const forged = { id: 'b', author: 'other', project_id: 'p2', session_id: 's2', domain: 'WORK',
    folder: 'Wrong', version: 90, updated_at: '2099-01-01', is_proposal: false, status: 'draft', title: 'A' };
  e.put(rel, doc(forged, 'original'));
  e.vault.reconcile();
  assert.deepEqual(e.vault.detail('a'), before);
  const raw = e.read(rel);
  const { meta } = parseNote(raw);
  assert.deepEqual([meta.id, meta.author, meta.project_id, meta.session_id, meta.domain, meta.version, meta.updated_at],
    ['a', 'writer', 'p1', 's1', 'PERSONAL', 1, before.updatedAt]);
  assert.ok(!Object.hasOwn(meta, 'folder'));
  const copy = 'PERSONAL/Proposals/copy.md';
  e.put(copy, raw);
  e.vault.reconcile();
  const copyId = String(parseNote(e.read(copy)).meta.id);
  assert.notEqual(copyId, 'a');
  assert.equal(e.vault.detail(copyId).status, 'review');
  fs.mkdirSync(path.join(e.vaultDir, 'PERSONAL/Notes'), { recursive: true });
  fs.renameSync(path.join(e.vaultDir, copy), path.join(e.vaultDir, 'PERSONAL/Notes/moved.md'));
  e.vault.reconcile();
  assert.equal(e.vault.detail(copyId).relPath, 'PERSONAL/Notes/moved.md');
  assert.equal(e.read(rel), raw);
  assert.throws(() => e.vault.create({ id: 'A', title: 'Another', domain: 'PERSONAL', folder: 'Proposals', isProposal: true }), { statusCode: 409 });
});

test('LiveSync chunks never replace approved text before a stable read', (t) => {
  const e = env(t, { settleMs: 2000, quietMs: 60_000 });
  const n = e.vault.create({ title: 'Chunks', folder: '', domain: 'PERSONAL', isProposal: true });
  const approved = e.vault.setStatus(n.id, 'approved', 1);
  const original = e.read(approved.relPath);
  const read = t.mock.method(e.vault.store, 'read');
  for (const size of [0, 512 * 1024, 1024 * 1024]) {
    e.put(approved.relPath, 'x'.repeat(size));
    e.vault.ingestChanged([approved.relPath]);
    e.clock.now += 1900;
    e.vault.reconcile();
    assert.deepEqual(e.vault.detail(n.id), approved);
  }
  assert.equal(read.mock.callCount(), 0);
  e.put(approved.relPath, original + 'finished');
  e.vault.reconcile();
  assert.throws(() => e.vault.save(n.id, 1, 'race'), { statusCode: 409 });
  e.clock.now += 2000;
  e.vault.reconcile();
  assert.equal(e.vault.detail(n.id).status, 'review');
  assert.equal(parseNote(e.read(approved.relPath)).meta.status, 'review');
  assert.equal(e.vault.revision(n.id, 1).markdown, approved.markdown);
  assert.equal(e.vault.detail(n.id).version, 2);
});

test('plain text gets a single guarded header write after the last quiet minute, with no loop', (t) => {
  const e = env(t, { settleMs: 2000, quietMs: 60_000 });
  const rel = 'PERSONAL/Proposals/plain.md';
  const write = t.mock.method(e.vault.store, 'write');
  const edit = (raw: string) => {
    e.put(rel, raw);
    e.vault.ingestChanged([rel]);
    e.clock.now += 2000;
    e.vault.reconcile();
  };
  edit('# Plan');
  const id = e.rows()[0].id;
  assert.equal(e.vault.detail(id).status, 'review');
  e.clock.now += 59_000;
  edit('# Plan\nmore');
  e.clock.now += 59_999;
  e.vault.reconcile();
  assert.equal(write.mock.callCount(), 0);
  assert.equal(e.vault.detail(id).markdown, '# Plan\nmore');
  e.clock.now++;
  e.vault.reconcile();
  const raw = e.read(rel);
  assert.equal(parseNote(raw).meta.version, 2);
  assert.equal(parseNote(raw).meta.id, id);
  e.vault.ingestChanged([rel]);
  e.clock.now += 120_000;
  e.vault.reconcile();
  assert.equal(write.mock.callCount(), 1);
  assert.equal(e.vault.revisions(id).length, 2);
  assert.equal(e.read(rel), raw);
});

test('proposal tampering warns during the quiet period and false approvals are repaired immediately', (t) => {
  const e = env(t, { quietMs: 60_000 });
  const n = e.vault.create({ title: 'Gate', domain: 'PERSONAL', folder: '', isProposal: true });
  const rel = n.rel_path!;
  const raw = e.read(rel).replace('is_proposal: true', 'is_proposal: false').replace('"review"', '"rejected"');
  e.put(rel, raw);
  e.vault.reconcile();
  assert.equal(e.vault.detail(n.id).statusWarning, true);
  assert.equal(e.vault.detail(n.id).status, 'review');
  assert.equal(e.read(rel), raw);
  e.put(rel, raw.replace('"rejected"', '"approved"'));
  e.vault.reconcile();
  assert.equal(parseNote(e.read(rel)).meta.status, 'review');
});

test('stale versions compare against the last hub write, keeping rapid flagged revisions separate', (t) => {
  const e = env(t, { quietMs: 60_000 });
  const n = e.vault.create({ title: 'History', domain: 'PERSONAL', folder: '', isProposal: false });
  const old = e.read(n.rel_path!);
  const saved = e.vault.save(n.id, 1, 'second');
  const base = e.read(saved.relPath);
  for (const text of ['third', 'fourth']) {
    e.put(saved.relPath, base.replace('second', text));
    e.vault.reconcile();
    assert.equal(e.vault.detail(n.id).conflict, false);
  }
  for (const text of ['phone', 'phone again']) {
    e.put(saved.relPath, old + text);
    e.vault.reconcile();
    assert.equal(e.vault.detail(n.id).conflict, true);
  }
  assert.equal(e.vault.revision(n.id, 4).markdown, 'fourth');
  assert.equal(e.vault.revision(n.id, 5).markdown, '# History\nphone');
  assert.deepEqual(e.vault.revisions(n.id).map(r => r.version), [6, 5, 4, 3, 2, 1]);
});

test('sync conflict copies cannot take over a proposal or be approved', (t) => {
  const e = env(t);
  const n = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: '', isProposal: true });
  e.vault.setStatus(n.id, 'approved', 1);
  for (const suffix of ['sync-conflict-phone', 'conflict-tablet']) {
    const rel = 'PERSONAL/Proposals/plan.' + suffix + '.md';
    e.put(rel, e.read(n.rel_path!) + suffix);
    e.vault.reconcile();
    const copy = e.rows().find(r => r.rel_path === rel)!;
    assert.notEqual(copy.id, n.id);
    assert.equal(e.vault.detail(copy.id).conflict, true);
    assert.equal(copy.is_proposal, 0);
    assert.equal(copy.status, 'evergreen');
    assert.throws(() => e.vault.setStatus(copy.id, 'approved', copy.version), { statusCode: 409 });
  }
  assert.equal(e.vault.detail(n.id).status, 'approved');
});

test('deletes over five pause even below 20 percent and confirmation rechecks files', (t) => {
  const e = env(t);
  const notes = Array.from({ length: 32 }, (_, i) => e.vault.create({
    title: 'Note ' + i, domain: 'PERSONAL', folder: '', isProposal: false,
  }));
  const batch = notes.slice(0, 6);
  const raw = e.read(batch[0].rel_path!);
  for (const n of batch) fs.unlinkSync(path.join(e.vaultDir, n.rel_path!));
  e.vault.reconcile();
  assert.equal(e.vault.tree('PERSONAL').pendingDeletes.length, 6);
  e.put(batch[0].rel_path!, raw);
  assert.throws(() => e.vault.confirmDeletes('PERSONAL', batch.map(n => n.id)), { statusCode: 409 });
  assert.equal(e.rows().length, 32);
  e.vault.confirmDeletes('PERSONAL', batch.slice(1).map(n => n.id));
  assert.equal(e.rows().length, 27);
  const restored = e.vault.restore(batch[1].id);
  assert.equal(parseNote(e.read(restored.relPath)).body, batch[1].markdown);
  assert.equal(restored.version, batch[1].version);
});
