/** Edit-versus-delete race: a queued hub header write must not undo a phone delete. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseNote } from '../src/vault/frontmatter.js';
import { doc, PROJECTS, setup } from './vaultHelpers.js';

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

const OLD_PLAN = 'PERSONAL/Proposals/plan.md';
const FILED_PLAN = 'PERSONAL/Wiki/Projects/Project One/proposals/plan.md';

test('migration skips a LiveSync conflict and cannot recreate a source deleted during filing', (t) => {
  let projectsLoaded = false;
  const e = env(t, { project: id => projectsLoaded ? PROJECTS[id] : undefined });
  e.put(OLD_PLAN, doc({ id: 'plan', project_id: 'p1' }, 'plan'));
  e.vault.ingestChanged([OLD_PLAN]);
  e.vault.reportLiveSync('PERSONAL', true, [OLD_PLAN]);
  projectsLoaded = true;
  assert.deepEqual(e.vault.migrateProjectProposals(), { moved: 0 });
  assert.equal(e.has(OLD_PLAN), true);
  e.vault.reportLiveSync('PERSONAL', true, [], [OLD_PLAN]);
  const rename = e.vault.store.renameNote.bind(e.vault.store);
  e.vault.store.renameNote = (...args) => {
    fs.unlinkSync(path.join(e.vaultDir, OLD_PLAN));
    return rename(...args);
  };
  assert.deepEqual(e.vault.migrateProjectProposals(), { moved: 0 });
  e.vault.reconcile();
  assert.equal(e.has(FILED_PLAN), false);
  const row = e.vault.row('plan')!;
  assert.ok(row.deleted_at || row.delete_pending);
});

test('replayed intake data cannot undo a newer revision or a delete of the filed note', (t) => {
  const e = env(t, { project: id => PROJECTS[id] });
  const plan = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: '', isProposal: true, projectId: 'p1' });
  const raw = e.read(FILED_PLAN);
  e.vault.save(plan.id, 1, 'newer canonical text');
  e.put(OLD_PLAN, raw);
  e.vault.ingestChanged([OLD_PLAN]);
  assert.equal(e.has(OLD_PLAN), false);
  assert.equal(e.vault.detail(plan.id).markdown, 'newer canonical text');
  assert.equal(e.rows().length, 1);

  fs.unlinkSync(path.join(e.vaultDir, FILED_PLAN));
  e.put(OLD_PLAN, raw);
  e.vault.ingestChanged([FILED_PLAN, OLD_PLAN]);
  assert.equal(e.has(FILED_PLAN), false);
  assert.equal(e.vault.row(plan.id)?.returned_path, OLD_PLAN);
  assert.equal(e.vault.row(plan.id)?.delete_pending, 1);
  e.vault.confirmDeletes('PERSONAL', [plan.id]);
  assert.equal(e.vault.tree('PERSONAL').deleted[0]?.cameBack, true);
});

test('a stale edited intake file remains available without a duplicate and can be retried', (t) => {
  const e = env(t, { project: id => PROJECTS[id] });
  const plan = e.vault.create({ title: 'Plan', domain: 'PERSONAL', folder: '', isProposal: true, projectId: 'p1' });
  const old = e.read(FILED_PLAN);
  e.vault.save(plan.id, 1, 'canonical update');
  e.put(OLD_PLAN, old + '\nagent update');
  e.vault.ingestChanged([OLD_PLAN]);
  assert.equal(e.vault.detail(plan.id).conflict, true);
  assert.equal(e.vault.detail(plan.id).markdown, 'canonical update');
  assert.equal(e.has(OLD_PLAN), true);
  assert.equal(e.rows().length, 1);

  e.put(OLD_PLAN, e.read(FILED_PLAN) + '\nagent update');
  e.vault.ingestChanged([OLD_PLAN]);
  assert.equal(e.vault.detail(plan.id).conflict, false);
  assert.match(e.vault.detail(plan.id).markdown, /canonical update\s+agent update/);
  assert.equal(e.has(OLD_PLAN), false);
});

test('a synced destination arriving before its intake delete keeps the same note', (t) => {
  let projectsLoaded = false;
  const e = env(t, { project: id => projectsLoaded ? PROJECTS[id] : undefined });
  e.put(OLD_PLAN, doc({ id: 'plan', project_id: 'p1' }, 'plan'));
  e.vault.ingestChanged([OLD_PLAN]);
  projectsLoaded = true;
  e.put(FILED_PLAN, e.read(OLD_PLAN));
  e.vault.ingestChanged([FILED_PLAN]);
  fs.unlinkSync(path.join(e.vaultDir, OLD_PLAN));
  e.vault.ingestChanged([OLD_PLAN]);
  assert.deepEqual(e.rows().map(row => [row.id, row.rel_path, row.version]), [['plan', FILED_PLAN, 1]]);
  assert.equal(e.vault.noteAtPath(OLD_PLAN)?.id, 'plan');
});
