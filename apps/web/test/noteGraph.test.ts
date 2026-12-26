import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRows, mergeTrees } from '../src/components/notes/noteRows';
import { buildNoteGraph, indexWikilinks, resolveNoteGraph } from '../src/lib/noteGraph';
import { graphPointer } from '../src/lib/noteGraphLayout';
import { resolveWikilink } from '../src/lib/noteImages';
import { defaultView } from '../src/lib/notesView';
import type { NoteGraphEntry, NoteTree, TreeNote } from '../src/lib/vaultApi';

function note(id: string, domain: TreeNote['domain'] = 'PERSONAL', fields: Partial<TreeNote> = {}): TreeNote {
  return {
    id, title: id, domain, archived: false, folder: 'Notes', hasSession: true,
    relPath: `${domain}/Notes/${id}.md`, isProposal: false, status: 'evergreen',
    version: 1, author: 'test', updatedAt: '', conflict: false, inProject: true, inSession: true,
    ...fields,
  };
}

const tree = (...notes: TreeNote[]): NoteTree => ({
  notes: notes.filter(n => !n.archived), archived: notes.filter(n => n.archived), folders: [],
});
const entry = (id: string, ...links: string[]): NoteGraphEntry => ({ id, version: 1, tags: ['Shared'], links });

test('link index agrees with the reader on precedence, path suffixes, old archive paths and duplicates', () => {
  const notes = [
    note('first', 'PERSONAL', { title: 'Second', aliases: ['old', 'name', 'first alias'] }),
    note('second', 'PERSONAL', { title: 'Shared', aliases: ['first alias', 'second alias'], relPath: 'PERSONAL/Notes/A/name.md' }),
    note('third', 'PERSONAL', { title: 'SHARED', relPath: 'PERSONAL/Notes/B/name.md' }),
    note('old-id', 'PERSONAL', { archived: true, relPath: 'PERSONAL/Archive/Proposals/old.md' }),
  ];
  const indexed = indexWikilinks(notes);
  for (const target of [' SECOND.md ', 'Shared', 'NAME', 'Notes/B/name', 'A/name', 'first alias', 'second alias',
    'old', 'PERSONAL/Proposals/old.md', 'Archive/Proposals/old.md', 'old-id', 'missing', '']) {
    assert.equal(indexed(target), resolveWikilink(target, notes), target);
  }
});

test('global filters handle cycles, reciprocals, orphans, scope, type and status', () => {
  const p = note('p', 'PERSONAL', { isProposal: true, status: 'approved' });
  const r = note('r', 'PERSONAL', { isProposal: true, status: 'review', inSession: false });
  const wiki = note('wiki', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/index.md' });
  const archived = note('old', 'PERSONAL', { archived: true });
  const merged = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(p, r, wiki, archived, note('orphan'))]]));
  const entries = new Map([['PERSONAL' as const, [
    entry('p', 'r', 'r.md', 'P', 'wiki', 'old'), entry('r', 'p', 'wiki'),
    entry('wiki', 'p'), entry('old', 'p'), entry('orphan'), entry('trash', 'p'),
  ]]]);
  const view = defaultView('full');
  const model = buildNoteGraph(merged, entries, view);
  assert.deepEqual([...model.nodes.keys()], ['note:p', 'note:r', 'note:wiki', 'note:orphan']);
  assert.equal(model.edges.length, 5);
  assert.equal(model.lines.length, 3);
  assert.equal(model.nodes.get('note:wiki')?.kind, 'project');
  assert.ok(model.nodes.get('note:wiki')!.radius > model.nodes.get('note:p')!.radius);
  assert.deepEqual([...buildNoteGraph(merged, entries, view, { showOrphans: false }).nodes.keys()], ['note:p', 'note:r', 'note:wiki']);
  const approved = { ...view, statuses: ['approved' as const] };
  assert.deepEqual([...buildNoteGraph(merged, entries, approved).nodes.keys()], ['note:p']);
  assert.equal(buildNoteGraph(merged, entries, approved, { showOrphans: false }).nodes.size, 0);
  const proposals = buildNoteGraph(merged, entries, { ...view, type: 'proposals' });
  assert.deepEqual([...proposals.nodes.keys()], ['note:p', 'note:r']);
  assert.equal(proposals.lines.length, 1);
  assert.equal(buildNoteGraph(merged, entries, { ...view, scope: 'session' }).nodes.has('note:r'), false);
});

test('indexes hidden archived targets before filters, and tolerates a missing graph response', () => {
  const source = note('source');
  const visible = note('visible', 'PERSONAL', { aliases: ['hidden'] });
  const archived = note('hidden', 'PERSONAL', { archived: true });
  const merged = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(source, visible, archived)], ['EXTRAS', tree(note('e', 'EXTRAS'))]]));
  const entries = new Map([['PERSONAL' as const, [entry('source', 'hidden'), entry('visible'), entry('hidden')]]]);
  const model = buildNoteGraph(merged, entries, defaultView('full'));
  assert.deepEqual([...model.nodes.keys()], ['note:source', 'note:visible']);
  assert.deepEqual(model.edges, []);
});

test('WORK links stay separate even with identical titles and tags; only unsorted joins PERSONAL and EXTRAS', () => {
  const shared = note('loose', 'UNASSIGNED');
  const trees = new Map([
    ['PERSONAL' as const, tree(note('p', 'PERSONAL', { title: 'Target' }), shared)],
    ['EXTRAS' as const, tree(note('e', 'EXTRAS', { title: 'Target' }), shared)],
    ['WORK' as const, tree(note('w', 'WORK', { title: 'Target' }), shared)],
  ]);
  const entries = new Map([
    ['PERSONAL' as const, [entry('p', 'loose', 'e', 'w'), entry('loose', 'Target')]],
    ['EXTRAS' as const, [entry('e', 'loose', 'p', 'w'), entry('loose', 'Target')]],
    ['WORK' as const, [entry('w', 'loose', 'p', 'e', 'Target'), entry('loose', 'w')]],
  ]);
  const view = { ...defaultView('full'), domains: [...trees.keys()] };
  const personal = buildNoteGraph(mergeTrees('PERSONAL', trees, view.domains), entries, view);
  const extras = buildNoteGraph(mergeTrees('EXTRAS', trees, view.domains), entries, view);
  assert.deepEqual(personal.edges, [
    { source: 'note:p', target: 'note:loose' },
    { source: 'note:loose', target: 'note:p' },
    { source: 'note:e', target: 'note:loose' },
  ]);
  assert.ok(extras.edges.some(edge => edge.source === 'note:loose' && edge.target === 'note:e'));
  assert.equal(personal.nodes.get('note:w')?.cluster, 'WORK');
  assert.equal(personal.nodes.get('note:w')?.neighbours.size, 0);
  // A WORK session sees every domain's notes, unsorted ones included; links still follow their domain.
  const work = buildNoteGraph(mergeTrees('WORK', trees, view.domains), entries, view);
  assert.deepEqual([...work.nodes.keys()].sort(), ['note:e', 'note:loose', 'note:p', 'note:w']);
  assert.equal(work.nodes.get('note:w')?.neighbours.size, 0);
  const sorted = (edges: typeof work.edges) => edges.map(edge => `${edge.source}>${edge.target}`).sort();
  assert.deepEqual(sorted(work.edges), sorted(personal.edges));
});

test('pointer coordinates stay in logical pixels with page zoom and DPR', () => {
  for (const zoom of [0.75, 1, 1.25, 1.5]) {
    for (const dpr of [1, 2]) {
      const width = 400 * zoom;
      const height = 300 * zoom;
      const canvas = { width: width * dpr, height: height * dpr, clientWidth: 400, clientHeight: 300 };
      assert.deepEqual(
        graphPointer(
          { x: 10 + width / 4, y: 20 + height / 2 }, { left: 10, top: 20, width, height },
          { width: canvas.clientWidth, height: canvas.clientHeight },
        ),
        { x: 100, y: 150 },
      );
    }
  }
});

test('local depth follows both directions, keeps the open note, and stops at project pages', () => {
  const home = note('home');
  const neighbour = note('neighbour', 'PERSONAL', { isProposal: true, status: 'approved' });
  const project = note('project', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/project/index.md' });
  const notes = [home, neighbour, project, note('two'), note('three'), note('project-only')];
  const merged = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(...notes)]]));
  const entries = new Map([['PERSONAL' as const, [
    entry('home', 'project', 'home'), entry('neighbour', 'home', 'two'), entry('two', 'neighbour', 'three'),
    entry('three'), entry('project', 'project-only'), entry('project-only', 'project'),
  ]]]);
  const view = defaultView('full');
  const local = (noteId: string, depth: number) => buildNoteGraph(merged, entries, view, {}, { noteId, depth });
  const first = local('home', 1);
  assert.deepEqual([...first.nodes.keys()], ['note:home', 'note:neighbour', 'note:project']);
  assert.deepEqual(first.edges, [
    { source: 'note:home', target: 'note:project' },
    { source: 'note:neighbour', target: 'note:home' },
  ]);
  const second = local('home', 2);
  assert.ok(second.nodes.has('note:two'));
  assert.ok(!second.nodes.has('note:three'));
  assert.ok(!second.nodes.has('note:project-only'));
  const third = local('home', 3);
  assert.ok(third.nodes.has('note:three'));
  assert.ok(!third.nodes.has('note:project-only'));
  assert.ok(local('project', 1).nodes.has('note:project-only'));
  const filtered = buildNoteGraph(merged, entries, { ...view, type: 'notes' },
    { showOrphans: false, showProjectPages: false }, { noteId: 'home', depth: 3 });
  assert.deepEqual([...filtered.nodes.keys()], ['note:home']);
  assert.deepEqual(filtered.edges, []);
  const openProject = buildNoteGraph(merged, entries, { ...view, statuses: ['approved'] },
    { showOrphans: false, showProjectPages: false }, { noteId: 'project', depth: 1 });
  assert.deepEqual([...openProject.nodes.keys()], ['note:project']);
});

test('tags match case-insensitively and OR together without acting as links or local bridges', () => {
  const trees = new Map([
    ['PERSONAL' as const, tree(note('p'), note('tag-only'), note('q'))],
    ['EXTRAS' as const, tree(note('e', 'EXTRAS'))],
    ['WORK' as const, tree(note('w', 'WORK'))],
  ]);
  const entries = new Map([
    ['PERSONAL' as const, [entry('p', 'q'), { ...entry('q'), tags: ['Second'] }, { ...entry('tag-only'), tags: ['shared', 'SHARED'] }]],
    ['EXTRAS' as const, [{ ...entry('e'), tags: ['shared'] }]],
    ['WORK' as const, [{ ...entry('w'), tags: ['shared'] }]],
  ]);
  const view = { ...defaultView('full'), domains: [...trees.keys()] };
  const merged = mergeTrees('PERSONAL', trees, view.domains);
  const filtered = buildNoteGraph(merged, entries, view, { tags: ['tag:OTHER:second', 'tag:WORK:shared'] });
  assert.deepEqual([...filtered.nodes.keys()], ['note:q', 'note:w']);
  const graph = buildNoteGraph(merged, entries, view, { showTags: true });
  assert.equal(graph.nodes.get('tag:OTHER:shared')?.label, '#Shared');
  assert.deepEqual([...graph.nodes.get('tag:OTHER:shared')!.neighbours], ['note:p', 'note:tag-only', 'note:e']);
  assert.deepEqual([...graph.nodes.get('tag:WORK:shared')!.neighbours], ['note:w']);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.lines.length, 6);

  const noOrphans = buildNoteGraph(merged, entries, view, { showTags: true, showOrphans: false });
  assert.deepEqual([...noOrphans.nodes.keys()], ['note:p', 'note:q', 'tag:OTHER:shared', 'tag:OTHER:second']);
  const local = buildNoteGraph(merged, entries, view, { showTags: true }, { noteId: 'p', depth: 3 });
  assert.deepEqual([...local.nodes.keys()], ['note:p', 'note:q', 'tag:OTHER:shared', 'tag:OTHER:second']);
  const work = buildNoteGraph(mergeTrees('WORK', trees, view.domains), entries, view, { showTags: true });
  assert.deepEqual([...work.nodes.keys()],
    ['note:w', 'note:p', 'note:tag-only', 'note:q', 'note:e', 'tag:WORK:shared', 'tag:OTHER:shared', 'tag:OTHER:second']);
  assert.deepEqual([...work.nodes.get('tag:WORK:shared')!.neighbours], ['note:w']);
});

test('missing and archived options preserve resolution, domain isolation and depth', () => {
  const old = note('old', 'PERSONAL', { archived: true, relPath: 'PERSONAL/Archive/Notes/old.md' });
  const trees = new Map([
    ['PERSONAL' as const, tree(note('p'), note('same-missing'), note('alias', 'PERSONAL', { aliases: ['old'] }), old)],
    ['WORK' as const, tree(note('w', 'WORK'))],
  ]);
  const entries = new Map([
    ['PERSONAL' as const, [entry('p', 'Gone', 'gone.md', 'Notes/old.md'), entry('same-missing', 'Gone'), entry('old', 'p'), entry('alias')]],
    ['WORK' as const, [entry('w', 'Gone')]],
  ]);
  const view = { ...defaultView('full'), domains: [...trees.keys()] };
  const merged = mergeTrees('PERSONAL', trees, view.domains);
  const missing = buildNoteGraph(merged, entries, view, { showMissing: true });
  assert.ok(!missing.nodes.has('note:old'));
  assert.deepEqual(missing.edges, [
    { source: 'note:p', target: 'missing:PERSONAL:gone' },
    { source: 'note:same-missing', target: 'missing:PERSONAL:gone' },
    { source: 'note:w', target: 'missing:WORK:gone' },
  ]);
  const local = buildNoteGraph(merged, entries, view,
    { showArchived: true, showMissing: true }, { noteId: 'p', depth: 3 });
  assert.deepEqual([...local.nodes.keys()], ['note:p', 'note:old', 'missing:PERSONAL:gone']);
  assert.equal(local.edges.length, 3);
  assert.equal(local.lines.length, 2);
  const openArchived = buildNoteGraph(merged, entries, view, {}, { noteId: 'old', depth: 1 });
  assert.ok(openArchived.nodes.has('note:old'));
  assert.ok(openArchived.nodes.has('note:p'));
});

test('the shared footer data includes saved incoming and outgoing pairs without a candidate cap', () => {
  const peers = Array.from({ length: 35 }, (_, index) => note(`peer-${index}`));
  const home = note('home', 'PERSONAL', { aliases: ['open note'] });
  const merged = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(home, ...peers)]]));
  const entries = new Map([['PERSONAL' as const, [
    entry('home', 'peer-0', 'Notes/peer-0.md', 'home'),
    ...peers.map(peer => entry(peer.id, 'open note', 'home')),
  ]]]);
  const view = defaultView('full');
  const resolved = resolveNoteGraph(merged, entries, view.domains);
  const links = resolved.get('home')!;
  const local = buildNoteGraph(merged, entries, view, {}, { noteId: 'home', depth: 1 }, resolved);
  assert.equal(links.backlinks.length, 35);
  assert.equal(links.outgoing.length, 1);
  assert.deepEqual(local.edges.filter(edge => edge.target === 'note:home').map(edge => edge.source),
    links.backlinks.map(note => `note:${note.id}`));
  assert.deepEqual(local.edges.filter(edge => edge.source === 'note:home').map(edge => edge.target),
    links.outgoing.map(link => `note:${link.note?.id}`));
});

test('a hidden-domain open note stays local in any session that can browse its domain', () => {
  const openNote = note('open', 'EXTRAS');
  const entries = new Map([['PERSONAL' as const, [entry('p', 'open')]], ['WORK' as const, [entry('w', 'open')]]]);
  const trees = new Map([['PERSONAL' as const, tree(note('p'))], ['WORK' as const, tree(note('w', 'WORK'))]]);
  const view = { ...defaultView('full'), domains: ['PERSONAL' as const] };
  const local = { noteId: openNote.id, depth: 1, openNote };
  const personal = buildNoteGraph(mergeTrees('PERSONAL', trees, view.domains), entries, view, {}, local);
  assert.deepEqual([...personal.nodes.keys()], ['note:open']);
  assert.deepEqual(personal.edges, []);
  const work = buildNoteGraph(mergeTrees('WORK', trees, view.domains), entries, view, {}, local);
  assert.deepEqual([...work.nodes.keys()], ['note:open']);
});

test('only a project folder index is a project hub', () => {
  const index = note('project-index', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/index.md' });
  const log = note('project-log', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/log.md' });
  const adr = note('project-adr', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/decisions/001-design.md' });
  const spec = note('project-spec-index', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/specs/index.md' });
  const proposal = note('plan', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app/proposals/index.md',
    isProposal: true, status: 'review', author: 'wiki-curator' });
  const flat = note('old-project', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Projects/app.md' });
  const learning = note('docker', 'PERSONAL', { relPath: 'PERSONAL/Wiki/Learnings/Docker/index.md' });
  const notes = [index, log, adr, spec, flat, proposal, learning];
  const merged = mergeTrees('PERSONAL', new Map([['PERSONAL', {
    ...tree(...notes), folders: ['Notes', 'Wiki/References', 'Wiki/Archive notes'],
  }]]));
  const entries = new Map([['PERSONAL' as const, notes.map(n => entry(n.id))]]);
  const view = defaultView('full');
  const graph = buildNoteGraph(merged, entries, view);
  assert.deepEqual([...graph.nodes.values()].filter(n => n.kind === 'project').map(n => n.id), ['note:' + index.id]);
  const hiddenWiki = buildNoteGraph(merged, entries, view, { wikiPages: 'hidden' });
  assert.equal(hiddenWiki.nodes.get('note:docker')?.kind, 'note');
  const rows = buildRows(merged, view, '', undefined, false, {}).rows;
  assert.deepEqual(rows.flatMap(row => row.type === 'folder' && !/^Wiki\/[^/]+\//.test(row.path) ? [row.path] : []),
    ['Wiki', 'Wiki/Projects', 'Wiki/Archive notes', 'Wiki/Learnings', 'Wiki/References', 'Notes']);
  const review = { ...view, type: 'proposals' as const, statuses: ['review' as const] };
  const proposals = buildNoteGraph(merged, entries, review, { wikiPages: 'hidden' });
  assert.equal(proposals.nodes.get('note:plan')?.kind, 'proposal');
  const sidebar = buildRows(merged, review, '', undefined, false, {});
  assert.equal(sidebar.counts.live, 1);
  const proposalFolder = sidebar.rows.find(row => row.type === 'folder' && row.path === 'Wiki/Projects/app/proposals');
  const proposalRow = sidebar.rows.find(row => row.type === 'note' && !row.review && row.note.id === proposal.id);
  assert.ok(proposalFolder && proposalRow);
  assert.equal(proposalRow.level, proposalFolder.level + 1);
});
