import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { parseNote } from '../src/vault/frontmatter.js';
import { wikiIdentity, wikiPageGeneration, wikiPageId } from '../src/vault/wikiLayout.js';
import { migrateWiki } from '../src/vault/wikiMigrate.js';
import { wikiEventMarker } from '../src/vault/wikiPage.js';
import { doc, setup } from './vaultHelpers.js';

const project = { id: 'p1', name: 'Project', domain: 'PERSONAL', machineId: 'midgard' } as const;
const oldPath = 'PERSONAL/Wiki/Projects/Project.md';
const folder = 'PERSONAL/Wiki/Projects/Project';
const approval = { noteId: 'architecture-plan', title: 'Architecture plan', version: 2, decidedAt: '2026-12-11T10:00:00.000Z' };
const history = `- 2026-12-11 · Approved [[architecture-plan|Architecture plan]] v2: Approved the design. ${wikiEventMarker(approval)}`;
const legacyBody = [
  '# Project', '', 'An introduction to preserve.', '',
  '## Overview', '', 'Existing summary.', '',
  '## Current state', '', 'Still in progress.', '',
  '## Open questions', '', 'Should we keep the compatibility layer?', '',
  '## Decisions', '', '- [[architecture-plan|Architecture plan]] v2 is the recorded decision.',
  '- Unlinked earlier decision.', '',
  '## History', '', history, '- 2026-12-12 · Session outcome.', '',
  '## Other section', '', 'Unfamiliar content.', '',
  '## Manual notes', '', 'My own text.  ', '', '## A heading in my notes', 'More text.  ', '',
].join('\n');

function legacy(t: TestContext) {
  const e = setup();
  t.after(e.cleanup);
  e.clock.now = Date.now();
  e.put(oldPath, doc({
    id: 'wiki-p1', title: project.name, author: 'wiki-curator', status: 'evergreen',
    is_proposal: false, version: 7, domain: project.domain, project_id: project.id,
  }, legacyBody));
  e.vault.reconcile();
  e.db.db.prepare(`INSERT INTO vault_decisions
    (note_id, domain, version, body_hash, title, decision, actor, decided_at, source, project_id)
    VALUES (?, ?, ?, '', ?, 'approved', 'user', ?, 'ui', ?)`).run(
    approval.noteId, project.domain, approval.version, approval.title, approval.decidedAt, project.id);
  e.clock.now += 121_000;
  return e;
}

test('page paths follow the existing domain and replacement suffixes', () => {
  assert.equal(wikiPageId('p1'), 'wiki-p1');
  assert.equal(wikiPageId('p1', 'architecture', 'WORK-2'), 'wiki-p1/WORK-2/architecture');
  assert.deepEqual(wikiIdentity('wiki-p1/WORK-2/architecture', 'p1', 'WORK'),
    { page: 'architecture', generation: 2, scoped: true });
  assert.equal(wikiPageGeneration('wiki-p1/WORK-2/architecture', 'p1', 'WORK'), 0);
  assert.equal(wikiIdentity('wiki-p1/WORK-2/architecture', 'p1', 'PERSONAL'), undefined);
  assert.equal(wikiIdentity('wiki-p1/specs/architecture', 'p1', 'WORK')?.page, 'specs/architecture');
});

test('migration retains content, aliases, revision history, log order and raw Manual notes', t => {
  const e = legacy(t);
  assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).migrated, true);
  assert.equal(e.has(oldPath), false);
  const index = e.vault.detail('wiki-p1');
  const log = e.vault.detail('wiki-p1/log');
  const adr = e.vault.detail('wiki-p1/decisions/001-architecture-plan');
  assert.equal(index.relPath, `${folder}/index.md`);
  assert.ok(index.aliases.includes('Project'));
  assert.ok(index.aliases.includes('Wiki/Projects/Project'));
  assert.ok(index.aliases.includes('PERSONAL/Wiki/Projects/Project'));
  assert.match(index.markdown, /## Current status\n\nStill in progress/);
  assert.match(index.markdown, /## Earlier decisions\n[\s\S]*Unlinked earlier decision/);
  assert.ok(e.read(index.relPath).endsWith('My own text.  \n\n## A heading in my notes\nMore text.  \n\n'));
  assert.match(index.markdown, /### From the original Other section/);
  assert.ok(index.markdown.includes('An introduction to preserve.'));
  assert.ok(index.markdown.includes(adr.id));
  assert.ok(adr.markdown.includes('- [[architecture-plan|Architecture plan]] v2 is the recorded decision.'));
  assert.ok(log.markdown.includes(history));
  assert.ok(log.markdown.indexOf(history) < log.markdown.indexOf('Session outcome.'));
  assert.ok(e.db.db.prepare('SELECT 1 FROM vault_note_revisions WHERE note_id = ? AND version = 7').get(index.id));
  const before = [index, log, adr].map(note => e.read(note.relPath));
  assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).migrated, false);
  assert.deepEqual([index, log, adr].map(note => e.read(note.relPath)), before);
});

for (const stopAfter of ['log', 'decisions/001-architecture-plan', 'index'] as const) {
  test(`migration resumes after saving ${stopAfter}`, t => {
    const e = legacy(t);
    const save = e.vault.saveWiki.bind(e.vault);
    e.vault.saveWiki = (...args) => {
      const result = save(...args);
      if ((args[3]?.page ?? 'index') === stopAfter) throw new Error('Interrupted write');
      return result;
    };
    assert.throws(() => migrateWiki(e.db, e.vault, project, e.clock.now), /Interrupted write/);
    assert.ok(e.has(oldPath));
    e.vault.saveWiki = save;
    assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).migrated, true);
    assert.equal(e.vault.detail('wiki-p1').relPath, `${folder}/index.md`);
    assert.equal(e.vault.detail('wiki-p1/log').markdown.match(/wiki-event:/g)?.length, 1);
    assert.equal(e.vault.nextWikiAdr(project), 2);
  });
}

test('migration waits for recent edits and resolves no content while the source conflicts', t => {
  const e = legacy(t);
  const source = e.vault.detail('wiki-p1');
  e.vault.save(source.id, source.version, source.markdown.replace('Existing summary.', 'Edited summary.'));
  assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).waitUntil, e.clock.now + 120_000);
  e.vault.reportLiveSync('PERSONAL', true, [oldPath]);
  e.clock.now += 121_000;
  assert.throws(() => migrateWiki(e.db, e.vault, project, e.clock.now), /needs attention/);
  assert.equal(e.has(`${folder}/log.md`), false);
  e.vault.reportLiveSync('PERSONAL', false, [], [oldPath]);
  assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).migrated, true);
  assert.match(e.vault.detail('wiki-p1').markdown, /Edited summary/);
});

test('a restored flat wiki still migrates under the original identity', t => {
  const e = legacy(t);
  const old = e.vault.detail('wiki-p1');
  e.vault.deleteNote(old.id, project.domain, old.version, old.textHash);
  assert.equal(e.vault.restore(old.id, undefined, project.domain).id, old.id);
  e.clock.now += 121_000;
  assert.equal(migrateWiki(e.db, e.vault, project, e.clock.now).migrated, true);
  assert.equal(e.vault.detail(old.id).relPath, `${folder}/index.md`);
});

test('replacing one sub-page leaves the index, other pages and the other domain alone', t => {
  const e = setup();
  t.after(e.cleanup);
  const work = { ...project, domain: 'WORK' } as const;
  const index = e.vault.saveWiki(project, null, '# Project');
  const workIndex = e.vault.saveWiki(work, null, '# Work project');
  const personal = e.vault.saveWiki(project, null, '# Personal architecture', { page: 'architecture' });
  const original = e.vault.saveWiki(work, null, '# Work architecture', { page: 'architecture' });
  const log = e.vault.saveWiki(work, null, '# Work log', { page: 'log' });
  assert.equal(workIndex.id, 'wiki-p1/WORK');
  assert.equal(original.id, 'wiki-p1/WORK/architecture');
  assert.equal(log.id, 'wiki-p1/WORK/log');
  e.vault.deleteNote(original.id, work.domain, original.version, original.textHash);
  assert.equal(e.vault.wikiBase(work, 'architecture').note, null);
  const restored = e.vault.restore(original.id, undefined, work.domain);
  assert.equal(restored.id, original.id);
  e.vault.deleteNote(restored.id, work.domain, restored.version, restored.textHash);
  const next = e.vault.saveWiki(work, null, '# New work architecture', { page: 'architecture' });
  assert.equal(next.id, 'wiki-p1/WORK-2/architecture');
  assert.equal(next.relPath, restored.relPath);
  assert.equal(parseNote(e.read(next.relPath)).meta.id, next.id);
  assert.ok(next.aliases.includes('wiki-p1/architecture'));
  assert.throws(() => e.vault.restore(original.id, undefined, work.domain), /wiki was replaced/);
  assert.equal(e.vault.wikiBase(project).note?.id, index.id);
  assert.equal(e.vault.wikiBase(work).note?.id, workIndex.id);
  assert.equal(e.vault.wikiBase(project, 'architecture').note?.id, personal.id);
  assert.equal(e.vault.wikiBase(work, 'log').note?.id, log.id);
  assert.ok(e.vault.store.move(next.relPath, 'WORK/Notes/Moved architecture.md'));
  e.vault.reconcile();
  assert.equal(e.vault.wikiBase(work, 'architecture').note?.relPath, 'WORK/Notes/Moved architecture.md');
});
