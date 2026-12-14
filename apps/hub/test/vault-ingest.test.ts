/** P1: files on disk reach the index. */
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

async function within(ms: number, check: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

test('a written file is listed within a second, also in a new folder and after rename-over', async (t) => {
  const e = env(t);
  e.vault.start();
  e.put('PERSONAL/Proposals/fresh.md', doc({ id: 'fresh', title: 'Fresh' }, 'one'));
  assert.ok(await within(1000, () => e.vault.tree('PERSONAL').notes.some((n) => n.id === 'fresh')));
  const note = e.vault.detail('fresh');
  assert.deepEqual(
    [note.folder, note.isProposal, note.status, note.domain],
    ['Proposals', true, 'review', 'PERSONAL']
  );

  const tmp = path.join(e.vaultDir, 'PERSONAL/Proposals/.tmp');
  fs.writeFileSync(tmp, doc({ id: 'fresh', title: 'Fresh' }, 'two'));
  fs.renameSync(tmp, path.join(e.vaultDir, 'PERSONAL/Proposals/fresh.md'));
  assert.ok(await within(1000, () => e.vault.detail('fresh').markdown === 'two'));
  assert.equal(e.vault.detail('fresh').version, 2);

  e.put('PERSONAL/New/deeper/n.md', '# Deep');
  assert.ok(await within(1500, () => e.rows().some((n) => n.title === 'Deep')));
  fs.rmSync(path.join(e.vaultDir, 'PERSONAL/New'), { recursive: true });
  assert.ok(await within(1500, () => !e.rows().some((n) => n.title === 'Deep')));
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
  assert.ok(e.db.getVaultNote('a')!.deleted_at);
  assert.ok(e.events.some((ev) => ev.type === 'deleted' && ev.id === 'a'));
  e.put('PERSONAL/Archive/a2.md', doc({ id: 'a', title: 'A' }, 'with id'));
  e.vault.reconcile();
  assert.equal(e.vault.detail('a').version, 1);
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
  assert.equal(e.vault.detail('PERSONAL/Notes/open').title, 'Heading');
  assert.deepEqual(e.vault.detail('keys').tags, ['x', 'y']);
  const before = e.read('PERSONAL/Notes/bad.md');
  e.vault.reconcile();
  assert.equal(e.read('PERSONAL/Notes/bad.md'), before);
  e.vault.save('keys', 1, 'new');
  assert.match(e.read('PERSONAL/Notes/keys.md'), /^custom: keep me$/m);
  assert.doesNotMatch(e.read('PERSONAL/Notes/keys.md'), /^title:/m);
});
