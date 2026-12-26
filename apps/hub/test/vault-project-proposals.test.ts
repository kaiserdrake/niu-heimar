import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseNote } from '../src/vault/frontmatter.js';
import { VaultService } from '../src/vault/service.js';
import { refreshWikiPages } from '../src/vault/wikiPage.js';
import { archiveOnDisk, doc, PROJECTS, SESSIONS, setup } from './vaultHelpers.js';

const project = PROJECTS.p1;
const intake = 'PERSONAL/Proposals/plan.md';
const filed = 'PERSONAL/Wiki/Projects/Project One/proposals/plan.md';

test('startup files existing proposals into the actual index folder, including the archive', (t) => {
  const indexFolder = 'Wiki/Projects/Project One-midgard-2';
  const archive = 'PERSONAL/Archive/Proposals/archived.md';
  const e = setup({ files: {
    [intake]: doc({ id: 'plan', project_id: project.id, session_id: 's1', custom: 'keep' }, 'plan'),
    [archive]: doc({ id: 'archived', project_id: project.id, version: 3 }, 'archived plan'),
    [`PERSONAL/${indexFolder}/index.md`]: doc({
      id: 'wiki-p1/PERSONAL-2', author: 'wiki-curator', domain: project.domain, project_id: project.id,
    }, '# Project One'),
  } });
  t.after(e.cleanup);
  e.vault.setStatus('plan', 'approved', 1);
  const before = e.read(intake);
  const inode = fs.statSync(path.join(e.vaultDir, intake)).ino;
  const history = e.vault.revisions('plan');
  const archivedBytes = e.read(archive);
  const boot = () => {
    const vault = new VaultService(e.db, { vaultDir: e.vaultDir, settleMs: 0, quietMs: 0,
      sessionInfo: id => SESSIONS[id], project: id => PROJECTS[id] });
    vault.init();
    return vault;
  };

  const vault = boot();
  const plan = vault.detail('plan');
  assert.equal(plan.relPath, `PERSONAL/${indexFolder}/proposals/plan.md`);
  assert.equal(e.read(plan.relPath), before);
  assert.equal(fs.statSync(path.join(e.vaultDir, plan.relPath)).ino, inode);
  assert.deepEqual([plan.status, plan.version, plan.sessionIds], ['approved', 1, ['s1']]);
  assert.deepEqual(vault.revisions('plan'), history);
  const archived = vault.detail('archived');
  assert.equal(archived.relPath, `PERSONAL/Archive/${indexFolder}/proposals/archived.md`);
  assert.equal(archived.archived, true);
  assert.equal(e.read(archived.relPath), archivedBytes);
  assert.ok(!e.has(intake) && !e.has(archive));
  assert.equal(boot().detail('plan').relPath, plan.relPath);
  assert.deepEqual(vault.migrateProjectProposals(), { moved: 0 });
  const pages = vault.wikiPageLinks(project, indexFolder);
  assert.deepEqual(pages.map(page => page.page), ['index']);
  assert.match(refreshWikiPages('# Project One', pages, vault.wikiProposalLinks(project, indexFolder)),
    /## Proposals\n\n- \[\[plan\|plan\]\]/);
});

test('an old-path edit revises the filed note and its approval, preserving canonical properties', (t) => {
  const e = setup({ project: id => PROJECTS[id] });
  t.after(e.cleanup);
  e.put(intake, doc({ id: 'plan', project_id: 'p1', custom: 'keep' }, 'one'));
  e.vault.ingestChanged([intake]);
  e.vault.setStatus('plan', 'approved', 1);
  const raw = e.read(filed);
  e.put(intake, raw.replace('custom: "keep"', 'extra: "new"').replace('\none\n', '\ntwo\n'));
  e.vault.ingestChanged([intake]);
  const note = e.vault.detail('plan');
  assert.deepEqual([note.relPath, note.version, note.markdown, note.status], [filed, 2, 'two', 'review']);
  assert.deepEqual(e.vault.revisions(note.id).map(revision => revision.version), [2, 1]);
  assert.equal(e.vault.noteAtPath(intake)?.id, note.id);
  assert.equal(e.has(intake), false);
  assert.deepEqual(e.rows().map(row => row.id), [note.id]);
  const { meta } = parseNote(e.read(filed));
  assert.deepEqual([meta.custom, meta.extra, meta.project_id], ['keep', 'new', 'p1']);
});

test('missing and unknown projects stay in intake and WORK proposals stay in WORK', (t) => {
  const e = setup({ project: id => PROJECTS[id] });
  t.after(e.cleanup);
  for (const [slug, projectId] of [['no-project', undefined], ['unknown', 'missing'], ['mismatch', 'pw']] as const) {
    const rel = `PERSONAL/Proposals/${slug}.md`;
    e.put(rel, doc({ id: slug, ...(projectId ? { project_id: projectId } : {}) }, slug));
    e.vault.ingestChanged([rel]);
    assert.equal(e.vault.detail(slug).relPath, rel);
  }
  e.put('WORK/Proposals/secret.md', doc({ id: 'secret', project_id: 'pw' }, 'private'));
  e.vault.ingestChanged(['WORK/Proposals/secret.md']);
  assert.deepEqual(e.vault.tree('WORK').notes.map(note => note.relPath), ['WORK/Wiki/Projects/Work Project/proposals/secret.md']);
  assert.ok(!e.vault.tree('PERSONAL').notes.some(note => note.id === 'secret'));
  assert.equal(e.vault.noteAtPath('PERSONAL/Proposals/secret.md'), undefined);
});

test('a legacy proposal restored from Trash is filed, with its properties and id', (t) => {
  let projectsLoaded = false;
  const e = setup({ project: id => projectsLoaded ? PROJECTS[id] : undefined });
  t.after(e.cleanup);
  e.put(intake, doc({ id: 'plan', project_id: 'p1', custom: 'keep' }, 'plan'));
  e.vault.ingestChanged([intake]);
  const { trashPath } = e.vault.deleteNote('plan', 'PERSONAL', 1);
  projectsLoaded = true;
  assert.equal(e.vault.restorePreview('plan', 'PERSONAL').relPath, filed);
  const restored = e.vault.restore('plan', undefined, 'PERSONAL');
  assert.deepEqual([restored.id, restored.relPath, restored.version], ['plan', filed, 1]);
  assert.equal(parseNote(e.read(filed)).meta.custom, 'keep');
  assert.equal(e.has(trashPath), false);
  const archived = archiveOnDisk(e, 'plan');
  assert.equal(archived.relPath, filed.replace('PERSONAL/', 'PERSONAL/Archive/'));
  assert.equal(e.vault.restore('plan').relPath, filed);
});

test('migration can be run on demand and repeated without changing the revision', (t) => {
  let projectsLoaded = false;
  const e = setup({ project: id => projectsLoaded ? PROJECTS[id] : undefined });
  t.after(e.cleanup);
  e.put(intake, doc({ id: 'plan', project_id: 'p1' }, 'plan'));
  e.vault.ingestChanged([intake]);
  projectsLoaded = true;
  assert.deepEqual(e.vault.migrateProjectProposals(), { moved: 1 });
  assert.deepEqual(e.vault.migrateProjectProposals(), { moved: 0 });
  assert.equal(e.vault.detail('plan').relPath, filed);
  assert.deepEqual(e.vault.revisions('plan').map(revision => revision.version), [1]);
});
