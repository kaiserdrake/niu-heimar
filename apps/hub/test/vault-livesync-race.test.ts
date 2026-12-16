/** Edit-versus-delete race: a queued hub header write must not undo a phone delete. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseNote } from '../src/vault/frontmatter.js';
import { setup } from './vaultHelpers.js';

const QUIET = 60_000;

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

/** What the 500 ms timer does for due repairs. */
function tick(e: ReturnType<typeof setup>, rel: string) {
  const v = e.vault as unknown as { cancelStaleRepair(rel: string): boolean };
  if (!v.cancelStaleRepair(rel)) e.vault.ingest(rel);
}

const REL = 'PERSONAL/Notes/phone.md';

function queued(e: ReturnType<typeof setup>) {
  // A headerless file from the phone: the hub queues a header repair.
  e.put(REL, 'plain text from the phone\n');
  e.vault.reconcile();
  const row = e.rows().find(r => r.rel_path === REL)!;
  assert.ok(row.repair_at, 'header repair is queued');
  assert.equal(e.read(REL), 'plain text from the phone\n');
  return row;
}

test('a delayed offline phone delete cancels the queued header write and never recreates the note', (t) => {
  const e = env(t, { quietMs: QUIET });
  const row = queued(e);
  // The phone deleted offline; the deletion reaches the vault folder after the quiet window.
  fs.rmSync(path.join(e.vaultDir, REL));
  e.clock.now += QUIET + 1;
  tick(e, REL);
  assert.equal(e.has(REL), false, 'queued write did not recreate the file');
  e.vault.reconcile();
  const after = e.db.db.prepare('SELECT deleted_at, delete_pending FROM vault_notes WHERE id = ?').get(row.id)!;
  assert.ok(after.deleted_at || after.delete_pending, 'delete is applied or paused for confirmation');
  assert.equal(e.has(REL), false);
  assert.equal(e.rows().filter(r => r.rel_path?.startsWith('PERSONAL/Notes/phone')).length, 1, 'no forked copy');
});

test('a pending delete or a livesync conflict report drops the queued repair', (t) => {
  const e = env(t, { quietMs: QUIET });
  const row = queued(e);
  e.db.db.prepare('UPDATE vault_notes SET delete_pending = 1 WHERE id = ?').run(row.id);
  e.clock.now += QUIET + 1;
  tick(e, REL);
  assert.equal(e.read(REL), 'plain text from the phone\n');
  assert.equal(e.rows().find(r => r.id === row.id)!.repair_at, null);

  const f = env(t, { quietMs: QUIET });
  const other = queued(f);
  f.vault.reportLiveSync('PERSONAL', true, [REL]);
  f.clock.now += QUIET + 1;
  tick(f, REL);
  assert.equal(f.read(REL), 'plain text from the phone\n');
  assert.equal(f.rows().find(r => r.id === other.id)!.repair_at, null);
});

test('the disk hash is rechecked right before a queued write', (t) => {
  const e = env(t, { quietMs: QUIET });
  queued(e);
  e.clock.now += QUIET + 1;
  // The phone edits again between the check and the repair: no header write over unseen content.
  e.put(REL, 'newer phone text\n');
  e.vault.ingest(REL);
  assert.equal(e.read(REL).includes('newer phone text'), true);
  assert.equal(e.read(REL).startsWith('---'), false, 'edited file is re-queued, not overwritten');
});

test('metadata-only bumps for an external edit wait for a substantive save', (t) => {
  const e = env(t);
  const n = e.vault.create({ title: 'Meta', domain: 'PERSONAL', folder: '', isProposal: false });
  const rel = n.rel_path!;
  const raw = e.read(rel);
  // Only a tag changes outside the hub; the body is identical.
  e.put(rel, raw.replace(/tags:[^\n]*\n(\s+-[^\n]*\n)*/, 'tags: ["extra"]\n'));
  const edited = e.read(rel);
  assert.notEqual(edited, raw);
  e.vault.reconcile();
  assert.equal(e.read(rel), edited, 'version/updated_at were not written back');
  assert.equal(parseNote(e.read(rel)).meta.version, 1);

  // A substantive edit writes the header again.
  e.put(rel, edited + 'more text\n');
  e.vault.reconcile();
  assert.ok(Number(parseNote(e.read(rel)).meta.version) >= 2);
});
