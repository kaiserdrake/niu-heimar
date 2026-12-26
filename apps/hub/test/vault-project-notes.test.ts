import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { readAttachment } from '../src/vault/assets.js';
import { rebaseLinks } from '../src/vault/noteLinks.js';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { AGENT_AUTHOR, VaultService } from '../src/vault/service.js';
import { doc, PROJECTS, SESSIONS, setup } from './vaultHelpers.js';

const project = PROJECTS.p1;
const folder = 'PERSONAL/Wiki/Projects/Project One';
const loose = 'PERSONAL/Notes/review.md';
const filed = `${folder}/notes/review.md`;
const agent = (id: string, extra: Record<string, unknown> = {}) =>
  doc({ id, author: 'reviewer', project_id: project.id, session_id: 's1', ...extra }, `# ${id}`);
const make = (options: Parameters<typeof setup>[0] = {}) => setup({ project: id => PROJECTS[id], ...options });

test('a new agent note with a known project is filed; other notes stay', (t) => {
  const e = make();
  t.after(e.cleanup);
  const stays = {
    'PERSONAL/Notes/mine.md': doc({ id: 'mine', author: 'kaiserdrake', project_id: 'p1' }, 'mine'),
    'PERSONAL/Notes/auto.md': doc({ id: 'auto', author: 'automation', project_id: 'p1' }, 'auto'),
    'PERSONAL/Notes/phone.md': doc({ id: 'phone', project_id: 'p1' }, 'no author, no session'),
    'PERSONAL/Notes/no-project.md': doc({ id: 'no-project', author: 'reviewer' }, 'none'),
    'PERSONAL/Notes/unknown.md': doc({ id: 'unknown', author: 'reviewer', project_id: 'missing' }, 'unknown'),
    'PERSONAL/Notes/mismatch.md': doc({ id: 'mismatch', author: 'reviewer', project_id: 'pw' }, 'other domain'),
    'PERSONAL/Notes/sub/nested.md': agent('nested'),
    'PERSONAL/Wiki/learning/placed.md': agent('placed'),
  };
  for (const [rel, content] of Object.entries(stays)) e.put(rel, content);
  e.put(loose, agent('review'));
  e.put('PERSONAL/Notes/headerless-agent.md', doc({ id: 'headerless', project_id: 'p1', session_id: 's1' }, 'agent'));
  e.put('WORK/Notes/work.md', doc({ id: 'work', author: 'tester', project_id: 'pw' }, 'work'));
  e.vault.ingestChanged([...Object.keys(stays), loose, 'PERSONAL/Notes/headerless-agent.md', 'WORK/Notes/work.md']);

  for (const rel of Object.keys(stays)) assert.ok(e.has(rel), rel);
  assert.equal(e.vault.detail('review').relPath, filed);
  assert.equal(e.vault.detail('headerless').relPath, `${folder}/notes/headerless-agent.md`);
  assert.equal(e.vault.detail('work').relPath, 'WORK/Wiki/Projects/Work Project/notes/work.md');
  assert.equal(e.vault.noteAtPath(loose)?.id, 'review');
  assert.ok(e.vault.detail('review').aliases.includes('PERSONAL/Notes/review'));
});

test('an agent write files a note whose project comes from its session', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(loose, doc({ id: 'review', author: 'reviewer' }, 'no project in the header'));
  e.vault.recordAgentWrite(path.join(e.vaultDir, loose), 's1', 'write');
  assert.equal(e.vault.detail('review').relPath, filed);
});

test('the session vault MCP creates agent notes that are filed', (t) => {
  const e = make();
  t.after(e.cleanup);
  const note = e.vault.create({ domain: 'PERSONAL', sessionId: 's1', folder: '', title: 'Review',
    isProposal: false, author: AGENT_AUTHOR });
  assert.equal(note.rel_path, filed);
});

test('a name clash numbers the file and a reported destination waits', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(filed, doc({ id: 'first', author: 'reviewer', project_id: 'p1' }, 'first'));
  e.put(loose, agent('second'));
  e.vault.ingestChanged([filed, loose]);
  assert.equal(e.vault.detail('second').relPath, `${folder}/notes/review (1).md`);

  e.vault.reportConflicts([`${folder}/notes/held.md`]);
  e.put('PERSONAL/Notes/held.md', agent('held'));
  e.vault.ingestChanged(['PERSONAL/Notes/held.md']);
  assert.equal(e.vault.detail('held').relPath, 'PERSONAL/Notes/held.md');
});

test('filed notes are ordinary notes, and a note moved back stays', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(loose, agent('review'));
  e.vault.ingestChanged([loose]);
  const note = e.vault.detail('review');
  assert.equal(note.relPath, filed);
  assert.equal(e.vault.save('review', note.version, 'edited', { agent: true }).markdown, 'edited');
  assert.ok(e.vault.search('PERSONAL', 'edited').includes('review'));
  assert.deepEqual(e.vault.wikiPages(project), []);
  assert.equal(e.vault.row('review')!.memory_type ?? null, null);

  assert.equal(e.vault.moveNote('review', 'Notes').relPath, loose);
  e.vault.save('review', e.vault.detail('review').version, 'edited again');
  e.vault.reconcile();
  assert.equal(e.vault.detail('review').relPath, loose);
  assert.deepEqual(e.vault.previewProjectNotes().moves, []);

  e.vault.moveNote('review', 'Wiki/Projects/Project One/notes');
  const current = e.vault.detail('review');
  e.vault.deleteNote('review', 'PERSONAL', current.version, current.textHash);
  assert.equal(e.vault.restore('review').relPath, filed);
});

test('a rewrite at the old Notes path revises the filed note', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(loose, agent('review'));
  e.vault.ingestChanged([loose]);
  e.put(loose, e.read(filed).replace('# review', '# review\n\nsecond draft'));
  e.vault.ingestChanged([loose]);
  assert.equal(e.has(loose), false);
  assert.match(e.vault.detail('review').markdown, /second draft/);
  assert.deepEqual(e.rows().map(row => row.id), ['review']);

  // Moving the file back by hand is a move, not a rewrite.
  fs.renameSync(path.join(e.vaultDir, filed), path.join(e.vaultDir, loose));
  e.vault.ingestChanged([loose, filed]);
  assert.equal(e.vault.detail('review').relPath, loose);
});

test('notes folders are open to users while the rest of the wiki stays managed', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(loose, agent('review'));
  e.put(`${folder}/index.md`, doc({ id: 'wiki-p1', author: 'wiki-curator', project_id: 'p1' }, '# Project One'));
  e.vault.ingestChanged([`${folder}/index.md`, loose]);
  const notes = 'Wiki/Projects/Project One/notes';
  e.vault.create({ domain: 'PERSONAL', folder: notes, title: 'By hand', isProposal: false });
  e.vault.createFolder('PERSONAL', `${notes}/sub`);
  assert.equal(e.vault.moveNote('review', `${notes}/sub`).folder, `${notes}/sub`);
  assert.throws(() => e.vault.renameFolder('PERSONAL', notes, 'Elsewhere'), /Protected/);
  assert.throws(() => e.vault.moveNote('wiki-p1', notes), /Wiki pages cannot be moved/);
  assert.throws(() => e.vault.moveNote('review', 'Wiki/Projects/Project One/specs'), /Wiki pages cannot be moved/);
});

test('wiki pages reuse the folder that already holds a project\'s notes', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put(loose, agent('review'));
  e.vault.ingestChanged([loose]);
  assert.equal(e.vault.wikiFolder(project), 'Wiki/Projects/Project One');
  e.put('PERSONAL/Notes/other.md', doc({ id: 'other', author: 'reviewer', project_id: 'p2' }, 'two'));
  e.vault.ingestChanged(['PERSONAL/Notes/other.md']);
  // A note moved into another project's folder does not claim it.
  e.vault.moveNote('other', 'Wiki/Projects/Project One/notes');
  assert.equal(e.vault.wikiFolder(project), 'Wiki/Projects/Project One');
  assert.equal(e.vault.wikiFolder(PROJECTS.p2), 'Wiki/Projects/Project Two');
});

test('existing notes move only through the migration, with ids, links and images intact', (t) => {
  const image = Buffer.from('89504e470d0a1a0a', 'hex');
  const archived = 'PERSONAL/Archive/Notes/old.md';
  const e = make({ init: false, files: {
    [loose]: doc({ id: 'review', author: 'reviewer', project_id: 'p1' },
      'See [[old]].\n\n![a](Assets/image.png)\n\n`![code](Assets/image.png)`'),
    [archived]: agent('old'),
    'PERSONAL/Notes/mine.md': doc({ id: 'mine', author: 'kaiserdrake', project_id: 'p1' }, 'mine'),
  } });
  t.after(e.cleanup);
  fs.mkdirSync(path.join(e.vaultDir, 'PERSONAL/Notes/Assets'), { recursive: true });
  fs.writeFileSync(path.join(e.vaultDir, 'PERSONAL/Notes/Assets/image.png'), image);
  e.vault.init();
  e.vault.reconcile();
  for (const tool of ['write', 'edit'] as const) e.vault.recordAgentWrite(path.join(e.vaultDir, loose), 's1', tool);
  assert.ok(e.has(loose) && e.has(archived), 'a restart and replayed transcripts move nothing');

  const { moves, blocked } = e.vault.previewProjectNotes();
  assert.deepEqual(blocked, []);
  assert.deepEqual(moves.map(move => [move.id, move.to]), [
    ['old', 'PERSONAL/Archive/Wiki/Projects/Project One/notes/old.md'],
    ['review', filed],
  ]);
  assert.ok(e.has(loose), 'the preview moves nothing');
  assert.deepEqual(e.vault.migrateProjectNotes(moves), { moved: 2, failed: [] });
  const note = e.vault.detail('review');
  assert.equal(note.markdown,
    'See [[old]].\n\n![a](../../../../Notes/Assets/image.png)\n\n`![code](Assets/image.png)`');
  assert.equal(e.vault.detail('old').archived, true);
  assert.deepEqual(readAttachment(e.vault.store, 'PERSONAL', 'image.png', 'Wiki/Projects/Project One/notes'), image);

  const again = new VaultService(e.db, { vaultDir: e.vaultDir, settleMs: 0, quietMs: 0,
    sessionInfo: id => SESSIONS[id], project: id => PROJECTS[id] });
  again.init();
  assert.deepEqual(again.previewProjectNotes().moves, []);
  assert.equal(again.detail('review').relPath, filed);
});

test('the migration moves only the previewed entries it is sent, within the session domain', async (t) => {
  const work = 'WORK/Notes/work.md';
  const e = make({ init: false, files: {
    [loose]: agent('review'),
    'PERSONAL/Notes/second.md': agent('second'),
    [work]: doc({ id: 'work', author: 'tester', project_id: 'pw', session_id: 'w1' }, 'work'),
  } });
  e.vault.init();
  const app = Fastify();
  t.after(async () => { await app.close(); e.cleanup(); });
  registerVaultRoutes(app, { db: e.db, vault: e.vault, sessionInfo: id => SESSIONS[id] });
  const url = '/api/vault/migrations/project-notes';
  const get = async (query = '') => (await app.inject({ url: url + query })).json();
  const post = (payload: object, query = '') => app.inject({ method: 'POST', url: url + query, payload });

  const all = await get();
  assert.deepEqual(all.moves.map((move: { id: string }) => move.id), ['review', 'second', 'work']);
  assert.deepEqual((await get('?sessionId=w1')).moves.map((move: { id: string }) => move.id), ['work']);
  assert.ok(e.has(loose) && e.has(work), 'the preview moves nothing');

  const foreign = await post(all, '?sessionId=w1');
  assert.equal(foreign.statusCode, 409);
  assert.equal((await post({ ...all, sessionId: 'w1' })).statusCode, 409);
  assert.equal((await post({})).statusCode, 400);
  assert.equal((await post({ moves: [{ ...all.moves[0], to: 'PERSONAL/Notes/elsewhere.md' }] })).statusCode, 409);
  assert.ok(e.has(loose) && e.has(work), 'a refused request moves nothing');

  // A note that turns up after the preview is not moved.
  e.put('PERSONAL/Notes/late.md', agent('late'));
  e.vault.reconcile({});
  const late = e.vault.detail('late').relPath;
  const subset = { moves: [all.moves[0]], blocked: all.blocked };
  assert.deepEqual((await post(subset)).json(), { moved: 1, failed: [] });
  assert.ok(e.has(filed) && e.has('PERSONAL/Notes/second.md') && e.has(work));
  assert.equal(e.vault.detail('late').relPath, late);
});

test('a destination that appears during the move is not overwritten', (t) => {
  const e = make({ init: false, files: { [loose]: doc({ id: 'review', author: 'reviewer', project_id: 'p1' },
    '![a](Assets/a.png)') } });
  t.after(e.cleanup);
  e.put('PERSONAL/Notes/Assets/a.png', 'png');
  e.vault.init();
  const before = e.read(loose);
  const { moves } = e.vault.previewProjectNotes();
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).endsWith('notes/review.md')) fs.writeFileSync(to, 'synced in');
    link(from, to);
  });
  assert.deepEqual(e.vault.migrateProjectNotes(moves), { moved: 0, failed: ['review'] });
  assert.equal(e.read(filed), 'synced in');
  assert.equal(e.read(loose), before, 'the links are put back with the note');
});

test('a note whose rewritten links would not fit stays where it is and is reported', (t) => {
  const link = '![a](Assets/a.png)';
  const header = doc({ id: 'review', author: 'reviewer', project_id: 'p1' }, '');
  const e = make({ init: false, files: {} });
  t.after(e.cleanup);
  e.put('PERSONAL/Notes/Assets/a.png', 'png');
  e.put(loose, header + link + '\n' + 'x'.repeat(1024 * 1024 - header.length - link.length - 400));
  e.vault.init();
  // Fill the note to just under the limit, after the hub has completed its header.
  e.put(loose, e.read(loose) + 'y'.repeat(1024 * 1024 - 8 - Buffer.byteLength(e.read(loose))));
  e.vault.reconcile({ boot: true });
  const before = e.read(loose);
  const preview = e.vault.previewProjectNotes();
  assert.deepEqual(preview.moves, []);
  assert.match(preview.blocked[0].reason, /1 MiB/);
  assert.equal(e.read(loose), before);
});

test('relative links keep naming the same files through filing and desktop moves', (t) => {
  for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
    const e = make({ init: false, files: {
      'PERSONAL/Notes/a.md': agent('a').replace('# a', '[b](./b.md) [plan](../Wiki/learning/plan.md) ![i](Assets/i.png)'),
      'PERSONAL/Notes/b.md': doc({ id: 'b', author: 'reviewer', project_id: 'p2' }, '[a](a.md)'),
      'PERSONAL/Wiki/learning/plan.md': doc({ id: 'plan' }, 'plan'),
      'PERSONAL/Notes/mine.md': doc({ id: 'mine', author: 'kaiserdrake' }, '[a](a.md)'),
    } });
    t.after(e.cleanup);
    e.put('PERSONAL/Notes/Assets/i.png', 'png');
    e.vault.init();
    const { moves } = e.vault.previewProjectNotes();
    for (const id of [first, second]) e.vault.migrateProjectNotes(e.vault.previewProjectNotes().moves.filter(m => m.id === id));
    assert.equal(moves.length, 2);
    assert.equal(e.vault.detail('a').markdown, '[b](../../Project%20Two/notes/b.md) ' +
      '[plan](../../../learning/plan.md) ![i](../../../../Notes/Assets/i.png)', `${first} first`);
    assert.equal(e.vault.detail('b').markdown, '[a](../../Project%20One/notes/a.md)', `${first} first`);
    assert.equal(e.vault.detail('mine').markdown, '[a](a.md)');

    const moved = e.vault.moveNote('a', 'Wiki/learning');
    assert.equal(moved.markdown,
      '[b](../Projects/Project%20Two/notes/b.md) [plan](plan.md) ![i](../../Notes/Assets/i.png)');
    assert.equal(e.vault.detail('b').markdown, '[a](../../../learning/a.md)');
    assert.ok(e.read(moved.relPath).includes(moved.markdown));
  }
});

test('a note can be moved to a project notes folder that does not exist yet', (t) => {
  const e = make({ init: false, files: { [loose]: agent('review') } });
  t.after(e.cleanup);
  e.vault.init();
  assert.equal(e.vault.moveNote('review', 'Wiki/Projects/niu-heimar/notes').relPath,
    'PERSONAL/Wiki/Projects/niu-heimar/notes/review.md');
  e.vault.reconcile();
  assert.deepEqual(e.vault.previewProjectNotes().moves, []);
});

test('a wiki page moved into a notes folder stays a managed wiki page', (t) => {
  const e = make();
  t.after(e.cleanup);
  const page = `${folder}/runbook.md`;
  e.put(`${folder}/index.md`, doc({ id: 'wiki-p1', author: 'wiki-curator', project_id: 'p1' }, '# Project One'));
  e.put(page, doc({ id: 'wiki-p1/runbook', author: 'wiki-curator', project_id: 'p1', domain: 'PERSONAL' }, 'run'));
  e.vault.ingestChanged([`${folder}/index.md`, page]);
  e.put(`${folder}/notes/runbook.md`, e.read(page));
  fs.unlinkSync(path.join(e.vaultDir, page));
  e.vault.ingestChanged([page, `${folder}/notes/runbook.md`]);
  const note = e.vault.detail('wiki-p1/runbook');
  assert.equal(note.relPath, `${folder}/notes/runbook.md`);
  assert.throws(() => e.vault.save(note.id, note.version, 'changed', { agent: true }), /managed by the hub/);
  assert.throws(() => e.vault.moveNote(note.id, 'Notes'), /cannot be moved/);
  assert.ok(e.vault.wikiPages(project).some(row => row.id === note.id), 'the curator still knows the page');
});

test('the hub serves the Assets folder a link names', (t) => {
  const e = make();
  t.after(e.cleanup);
  e.put('PERSONAL/Notes/Assets/d.png', '');
  e.put(`${folder}/notes/Assets/d.png`, '');
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  fs.writeFileSync(path.join(e.vaultDir, 'PERSONAL/Notes/Assets/d.png'), Buffer.concat([png, Buffer.from('inbox')]));
  fs.writeFileSync(path.join(e.vaultDir, `${folder}/notes/Assets/d.png`), Buffer.concat([png, Buffer.from('own')]));
  const read = (source?: string) => readAttachment(e.vault.store, 'PERSONAL', 'd.png',
    'Wiki/Projects/Project One/notes', source).subarray(8).toString();
  assert.equal(read('PERSONAL/Notes/Assets/d.png'), 'inbox');
  assert.equal(read(), 'own');
});

test('links are rebased only when they named a file from the old folder', () => {
  const rebase = (text: string) => rebaseLinks(text, 'D/Notes', 'D/Wiki/Projects/p/notes',
    file => file === 'D/Notes/Assets/a b.png' ? file : undefined);
  assert.equal(rebase('![x](Assets/a%20b.png "t") [y](<Assets/a b.png>)'),
    '![x](../../../../Notes/Assets/a%20b.png "t") [y](<../../../../Notes/Assets/a%20b.png>)');
  assert.equal(rebase('[r]: Assets/a%20b.png "t"\r'), '[r]: ../../../../Notes/Assets/a%20b.png "t"\r');
  for (const text of ['![x](Assets/missing.png)', '![x](https://h.test/Assets/a.png)', '![[a b.png]]',
    '```\n![x](Assets/a%20b.png)\n```']) assert.equal(rebase(text), text);
});
