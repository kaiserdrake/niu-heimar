/** Regressions for the seven bugs found in review. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { HubDatabase } from '../src/db.js';
import { VaultService } from '../src/vault/service.js';
import { doc, setup } from './vaultHelpers.js';

function env(t: TestContext, options?: Parameters<typeof setup>[0]) {
  const e = setup(options);
  t.after(e.cleanup);
  return e;
}

const note = (title: string, extra: { isProposal?: boolean } = {}) => ({
  title,
  folder: '',
  domain: 'PERSONAL' as const,
  isProposal: Boolean(extra.isProposal),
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
  assert.equal(e.vault.detail('lower').domain, 'WORK');
  assert.equal(e.vault.detail('title').domain, 'WORK');
  assert.equal(e.vault.detail('typo').relPath, 'Notes/typo.md');
  assert.equal(e.vault.detail('dbtypo').domain, 'UNASSIGNED');
  assert.ok(e.has('WORK/Notes/odd.md'));
});

test('6: the old POST body rewriting an approved proposal sends it back to review', (t) => {
  const e = env(t);
  e.vault.create(note('Plan', { isProposal: true }));
  e.vault.setStatus('plan', 'approved', 1);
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
  e.vault.setStatus('plan', 'approved', 1);
  const rel = e.vault.detail('plan').relPath;
  const small = e.read(rel);
  e.put(rel, small + 'x'.repeat(1100_000));
  e.vault.ingestChanged([rel]);
  assert.equal(e.vault.detail('plan').status, 'review');
  assert.match(e.read(rel), /^status: "review"$/m);
  assert.throws(() => e.vault.save('plan', e.vault.detail('plan').version, 'x'), { statusCode: 413 });
  e.vault.reconcile();
  assert.equal(e.vault.detail('plan').version, 2);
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
    const migrated = new VaultService(db, { settleMs: 0, vaultDir: e.vaultDir });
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


test('the retired couch_* columns are dropped from an existing database and never added to a fresh one', (t) => {
  const e = env(t);
  const columns = (db: HubDatabase) =>
    (db.db.prepare('PRAGMA table_info(vault_notes)').all() as unknown as Array<{ name: string }>).map((c) => c.name);
  assert.ok(!columns(e.db).some((c) => c.startsWith('couch_')));
  const n = e.vault.create(note('Legacy'));
  e.db.db.exec('ALTER TABLE vault_notes ADD COLUMN couch_rev TEXT; ALTER TABLE vault_notes ADD COLUMN couch_sha TEXT');
  e.db.db.prepare("UPDATE vault_notes SET couch_rev = '1-a', couch_sha = 'x' WHERE id = ?").run(n.id);
  const db = new HubDatabase(path.dirname(e.db.dbPath));
  try {
    assert.ok(!columns(db).some((c) => c.startsWith('couch_')));
    assert.equal(db.getVaultNote(n.id)?.title, 'Legacy');
    new HubDatabase(path.dirname(e.db.dbPath)).db.close();
  } finally {
    db.db.close();
  }
});
