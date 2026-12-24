import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecentRows, buildRows as build, matchesStatus, matchesType, mergeTrees, viewFromFilter, type Filter, type Scope } from '../src/components/notes/noteRows';
import { defaultDomains, defaultView, effectiveDomains, loadView, normalizeView, parseView, saveView, selectableDomains, viewKey } from '../src/lib/notesView';
import type { NoteTree, TreeNote } from '../src/lib/vaultApi';

function note(id: string, domain: TreeNote['domain'], archived = false): TreeNote {
  return {
    id, title: id, domain, archived, folder: 'Shared', hasSession: true,
    relPath: `${domain}/${archived ? 'Archive/' : ''}Shared/${id}.md`,
    isProposal: archived, status: 'review', version: 1, author: 'test',
    updatedAt: '', conflict: false, inProject: true, inSession: true,
  };
}

function tree(...notes: TreeNote[]): NoteTree {
  return { notes: notes.filter(n => !n.archived), archived: notes.filter(n => n.archived), folders: ['Shared'] };
}

const buildRows = (m: Parameters<typeof build>[0], scope: Scope, filter: Filter, ...rest: [string, Set<string> | undefined, boolean, Record<string, boolean>]) =>
  build(m, viewFromFilter(scope, filter), ...rest).rows;

const shared = note('loose', 'UNASSIGNED');
const merged = mergeTrees('PERSONAL', new Map([
  ['PERSONAL', tree(note('p', 'PERSONAL'), shared)],
  ['EXTRAS', tree(note('e', 'EXTRAS'), shared, note('old', 'EXTRAS', true))],
  ['WORK', tree(note('w', 'WORK'))], // never merged into a PERSONAL view
]));

test('All deduplicates unassigned notes and scopes folder actions and expansion by domain', () => {
  assert.deepEqual(merged.notes.map(n => n.id), ['p', 'loose', 'e']);
  const rows = buildRows(merged, 'all', 'all', '', undefined, false, {});
  assert.equal(new Set(rows.map(r => r.key)).size, rows.length);
  assert.deepEqual(rows.filter(r => r.type === 'group').map(r => r.label), ['PERSONAL', 'EXTRAS']);
  // With PERSONAL active, unsorted notes stay in its section so they can still be filed.
  const personal = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(note('p', 'PERSONAL'), shared)]]));
  assert.deepEqual(personal.sections.get('PERSONAL')!.notes.map(n => n.id), ['p', 'loose']);
  assert.deepEqual(personal.sections.get('UNASSIGNED')!.notes, []);
  const folders = rows.filter(r => r.type === 'folder');
  assert.deepEqual(folders.map(r => r.editable), [true, false]);
  const collapsed = buildRows(merged, 'all', 'all', '', undefined, false, { [folders[0].key]: false });
  assert.deepEqual(collapsed.filter(r => r.type === 'note').map(r => r.note.id), ['e']);
});

test('Session and Project ignore foreign flags and keep the original folder layout', () => {
  for (const scope of ['session', 'project'] as const) {
    const rows = buildRows(merged, scope, 'all', '', undefined, true, {});
    assert.deepEqual(rows.filter(r => r.type === 'note').map(r => r.note.id), ['loose', 'p']);
    assert.equal(rows[0].level, 0);
  }
});

test('archive, review and content search combine under the matching domain', () => {
  const search = (archive: boolean) => buildRows(merged, 'all', 'review', 'body', new Set(['old', 'p']), archive, {});
  assert.deepEqual(search(false).filter(r => r.type === 'note').map(r => r.note.id), []);
  assert.deepEqual(search(true).map(r => r.type === 'note' ? r.note.id : r.label), ['Archived', 'Shared', 'old']);
});

test('one collapsed Archived group holds the domains, not the other way around', () => {
  const both = mergeTrees('PERSONAL', new Map([
    ['PERSONAL', tree(note('p', 'PERSONAL'), note('pa', 'PERSONAL', true))],
    ['EXTRAS', tree(note('e', 'EXTRAS'), note('ea', 'EXTRAS', true))],
  ]));
  const closed = buildRows(both, 'all', 'all', '', undefined, true, {});
  const archived = closed.find(r => r.type === 'group' && r.key === 'archived');
  assert.ok(archived && archived.type === 'group' && !archived.open && archived.count === 2 && archived.level === 0);
  assert.ok(!closed.some(r => r.type === 'note' && r.note.archived));
  const open = buildRows(both, 'all', 'all', '', undefined, true, { archived: true });
  const from = open.findIndex(r => r.key === 'archived');
  assert.deepEqual(open.slice(from).filter(r => r.type === 'group').map(r => r.label), ['Archived', 'PERSONAL', 'EXTRAS']);
  assert.deepEqual(open.slice(from).filter(r => r.type === 'note').map(r => r.note.id), ['pa', 'ea']);
});

test('WORK sessions may select every domain (others show their Wiki only); PERSONAL never includes WORK by default', () => {
  assert.deepEqual(selectableDomains('WORK'), ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(defaultDomains('WORK'), ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(selectableDomains('PERSONAL'), ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(selectableDomains('EXTRAS'), ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(defaultDomains('PERSONAL'), ['PERSONAL', 'EXTRAS']);
  assert.deepEqual(defaultDomains('EXTRAS'), ['PERSONAL', 'EXTRAS']);
  const work = mergeTrees('WORK', new Map([
    ['WORK', tree(note('w', 'WORK'))],
    ['PERSONAL', tree(note('p', 'PERSONAL'), shared)], // even if handed in, it is dropped
  ]));
  assert.deepEqual(work.notes.map(n => n.id), ['w']);
  // A WORK session cannot be talked into other domains, even by an explicit selection.
  const forced = mergeTrees('WORK', new Map([
    ['WORK', tree(note('w', 'WORK'))],
    ['PERSONAL', tree(note('p', 'PERSONAL'))],
  ]), ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(forced.notes.map(n => n.id), ['w']);
  assert.deepEqual(forced.sync.map(s => s.domain), ['WORK']);
  assert.deepEqual(effectiveDomains(['PERSONAL', 'EXTRAS'], 'WORK'), ['WORK']);
});

test('a PERSONAL session can explicitly select WORK; only selected domains are merged, listed and synced', () => {
  const trees = new Map([
    ['PERSONAL', { ...tree(note('p', 'PERSONAL'), shared), syncRunning: true }],
    ['EXTRAS', tree(note('e', 'EXTRAS'), shared)],
    ['WORK', { ...tree(note('w', 'WORK'), note('wa', 'WORK', true)), syncRunning: false, deleted: [{ id: 'dw', title: 'dw', relPath: 'Notes/dw.md', cameBack: false }] }],
  ] as const);
  const withWork = mergeTrees('PERSONAL', new Map(trees), ['PERSONAL', 'WORK']);
  assert.deepEqual(withWork.notes.map(n => n.id), ['p', 'loose', 'w']);
  assert.deepEqual(withWork.archived.map(n => n.id), ['wa']);
  assert.deepEqual(withWork.sync, [{ domain: 'PERSONAL', running: true }, { domain: 'WORK', running: false }]);
  assert.deepEqual(withWork.deleted!.map(d => [d.id, d.domain]), [['dw', 'WORK']]);
  // WORK notes never carry the PERSONAL session's flags.
  assert.ok(!withWork.notes.find(n => n.id === 'w')!.inSession);
  const rows = build(withWork, viewFromFilter('all', 'all'), '', undefined, true, {}).rows;
  assert.deepEqual(rows.filter(r => r.type === 'group').map(r => r.label), ['PERSONAL', 'WORK', 'Archived']);
  assert.ok(!rows.some(r => r.type === 'note' && r.note.domain === 'EXTRAS'));
  // The default selection still hides WORK even when its tree is handed in.
  assert.deepEqual(mergeTrees('PERSONAL', new Map(trees)).notes.map(n => n.id), ['p', 'loose', 'e']);
  // WORK alone: no PERSONAL header or notes, unsorted notes dropped, WORK owns the single section.
  const only = mergeTrees('PERSONAL', new Map(trees), ['WORK']);
  assert.deepEqual(only.notes.map(n => n.id), ['w']);
  assert.equal(only.home, 'WORK');
  assert.deepEqual(only.sync, [{ domain: 'WORK', running: false }]);
  const onlyRows = build(only, viewFromFilter('all', 'all'), '', undefined, false, {}).rows;
  assert.ok(!onlyRows.some(r => r.type === 'group'));
  assert.deepEqual(onlyRows.filter(r => r.type === 'note').map(r => r.note.id), ['w']);
  // EXTRAS alone from a PERSONAL session: unsorted notes belong to the EXTRAS section.
  const extras = mergeTrees('PERSONAL', new Map(trees), ['EXTRAS']);
  assert.deepEqual(extras.sections.get('EXTRAS')!.notes.map(n => n.id), ['e', 'loose']);
  assert.ok(!extras.sections.has('PERSONAL') && !extras.sections.has('WORK'));
});

test('type and status predicates; statuses OR together and imply proposals', () => {
  const mk = (isProposal: boolean, status: TreeNote['status']) => ({ ...note('x', 'PERSONAL'), isProposal, status });
  assert.ok(matchesType(mk(true, 'review'), 'proposals') && !matchesType(mk(false, 'draft'), 'proposals'));
  assert.ok(matchesType(mk(false, 'draft'), 'notes') && matchesType(mk(true, 'review'), 'both'));
  assert.ok(matchesStatus(mk(false, 'draft'), []));
  assert.ok(matchesStatus(mk(true, 'approved'), ['review', 'approved']));
  assert.ok(!matchesStatus(mk(true, 'rejected'), ['review', 'approved']));
  assert.ok(!matchesStatus(mk(false, 'approved'), ['approved']));
  assert.equal(normalizeView({ scope: 'all', type: 'both', group: 'folder', statuses: ['approved'], domains: ['PERSONAL', 'EXTRAS'] }).type, 'proposals');
  assert.deepEqual(normalizeView({ scope: 'all', type: 'notes', group: 'folder', statuses: ['approved'], domains: ['PERSONAL', 'EXTRAS'] }).statuses, []);
});

test('counts, hidden conflicts and Recent ordering', () => {
  const a = { ...note('a', 'PERSONAL'), updatedAt: '2026-01-02', title: 'B' };
  const b = { ...note('b', 'PERSONAL'), updatedAt: '2026-01-02', title: 'A' };
  const c = { ...note('c', 'PERSONAL'), updatedAt: '2026-01-03', title: 'Z' };
  const d = { ...note('d', 'PERSONAL'), updatedAt: '2026-01-02', title: 'A' };
  assert.deepEqual(buildRecentRows([a, b, c, d], 'PERSONAL').map(r => r.type === 'note' && r.note.id), ['c', 'b', 'd', 'a']);
  const conflicted = { ...note('k', 'PERSONAL'), conflict: true, isProposal: false, inProject: false };
  const m = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(a, conflicted, note('old', 'PERSONAL', true))]]));
  const built = build(m, { scope: 'project', type: 'both', statuses: [], group: 'folder', domains: ['PERSONAL', 'EXTRAS'] }, '', undefined, true, {});
  assert.deepEqual(built.counts, { live: 1, archived: 1 });
  assert.equal(built.hiddenConflicts, 1);
  const recent = build(m, { scope: 'all', type: 'both', statuses: [], group: 'recent', domains: ['PERSONAL', 'EXTRAS'] }, '', undefined, false, {});
  assert.ok(recent.rows.every(r => r.type === 'note'));
});

test('view storage: defaults, legacy seed, malformed and denied storage', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(defaultView('sidebar', { hasProject: true, hasSession: true }).scope, 'project');
  assert.equal(defaultView('sidebar', { hasSession: true }).scope, 'session');
  assert.equal(defaultView('sidebar').scope, 'all');
  assert.deepEqual(defaultView('sidebar').domains, ['PERSONAL', 'EXTRAS']);
  assert.equal(defaultView('full', { hasProject: true }).scope, 'all');
  store.set('niu:notes:scope', 'session');
  assert.equal(loadView('sidebar', 'PERSONAL').scope, 'session');
  assert.equal(loadView('full', 'PERSONAL').scope, 'all');
  const view = normalizeView({ scope: 'all', type: 'both', group: 'recent', statuses: ['approved'], domains: ['WORK'] }, 'WORK');
  saveView('sidebar', 'WORK', view);
  assert.deepEqual(loadView('sidebar', 'WORK'), view);
  assert.equal(loadView('sidebar', 'PERSONAL').group, 'folder'); // per domain
  store.set(viewKey('sidebar', 'WORK'), '{nope');
  assert.equal(loadView('sidebar', 'WORK').scope, 'session');
  store.set(viewKey('sidebar', 'WORK'), JSON.stringify({ scope: 'x', type: 'both', group: 'folder', statuses: [] }));
  assert.equal(loadView('sidebar', 'WORK').type, 'both');
  // Views saved before the Domain filter have no `domains`: they get the session default, nothing else changes.
  const old = { scope: 'all', type: 'notes', group: 'recent', statuses: [] };
  store.set(viewKey('sidebar', 'PERSONAL'), JSON.stringify(old));
  assert.deepEqual(loadView('sidebar', 'PERSONAL'), { ...old, domains: ['PERSONAL', 'EXTRAS'] });
  store.set(viewKey('sidebar', 'WORK'), JSON.stringify(old));
  assert.deepEqual(loadView('sidebar', 'WORK').domains, ['WORK']);
  // The selection persists per surface, and junk or empty selections fall back to the default.
  saveView('full', 'PERSONAL', { ...defaultView('full'), domains: ['EXTRAS', 'WORK'] });
  assert.deepEqual(loadView('full', 'PERSONAL').domains, ['EXTRAS', 'WORK']);
  assert.deepEqual(loadView('sidebar', 'PERSONAL').domains, ['PERSONAL', 'EXTRAS']);
  assert.deepEqual(parseView({ ...old, domains: ['nope', 7] }, 'PERSONAL')!.domains, ['PERSONAL', 'EXTRAS']);
  assert.deepEqual(parseView({ ...old, domains: [] }, 'WORK')!.domains, ['WORK']);
  assert.deepEqual(normalizeView({ ...defaultView('full'), domains: ['WORK', 'PERSONAL', 'WORK'] }).domains, ['PERSONAL', 'WORK']);
  assert.deepEqual(defaultView('sidebar', { domain: 'WORK' }).domains, ['WORK']);
  (globalThis as any).localStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(loadView('sidebar', 'WORK', { hasProject: true }).scope, 'project');
  assert.doesNotThrow(() => saveView('sidebar', 'WORK', view));
});

test('mergeTrees merges Trash and sync state over permitted domains only, tagging each item', () => {
  const gone = (id: string, relPath: string) => ({ id, title: id, relPath, cameBack: false });
  const withTrash = (n: TreeNote, deleted: NoteTree['deleted'], syncRunning?: boolean): NoteTree => ({ ...tree(n), deleted, syncRunning });
  const m = mergeTrees('PERSONAL', new Map([
    ['PERSONAL', withTrash(note('p', 'PERSONAL'), [gone('d1', 'Notes/a.md'), gone('dup', 'Notes/z.md')], true)],
    ['EXTRAS', withTrash(note('e', 'EXTRAS'), [gone('d2', 'Notes/a.md'), gone('dup', 'Notes/z.md')], false)],
    ['WORK', withTrash(note('w', 'WORK'), [gone('dw', 'Notes/w.md')], true)],
  ]));
  assert.deepEqual(m.deleted!.map((d) => [d.id, d.domain]), [['d1', 'PERSONAL'], ['dup', 'PERSONAL'], ['d2', 'EXTRAS']]);
  assert.deepEqual(m.sync, [{ domain: 'PERSONAL', running: true }, { domain: 'EXTRAS', running: false }]);
  const w = mergeTrees('WORK', new Map([
    ['WORK', withTrash(note('w', 'WORK'), [gone('dw', 'Notes/w.md')], true)],
    ['PERSONAL', withTrash(note('p', 'PERSONAL'), [gone('d1', 'Notes/a.md')], true)],
  ]));
  assert.deepEqual(w.deleted!.map((d) => d.id), ['dw']);
  assert.deepEqual(w.sync, [{ domain: 'WORK', running: true }]);
  // A domain that failed to load is reported as unknown, not as stopped.
  const partial = mergeTrees('PERSONAL', new Map([['PERSONAL', withTrash(note('p', 'PERSONAL'), [], true)]]));
  assert.deepEqual(partial.sync, [{ domain: 'PERSONAL', running: true }, { domain: 'EXTRAS', running: null }]);
});

test('For review spans unselected domains, ignores filters, and stays WORK-only in a WORK session', () => {
  const pending = (id: string, domain: TreeNote['domain']) => ({ ...note(id, domain), isProposal: true });
  const trees = new Map([['PERSONAL', tree(pending('p', 'PERSONAL'))], ['WORK', tree(pending('w', 'WORK'))]] as const);
  const merged = mergeTrees('PERSONAL', new Map(trees), ['PERSONAL']);
  assert.deepEqual(merged.notes.map(n => n.id), ['p']);
  assert.deepEqual(merged.review.map(n => n.id), ['p', 'w']);
  assert.deepEqual(mergeTrees('WORK', new Map(trees)).review.map(n => n.id), ['w']);
  const view = normalizeView({ scope: 'all', type: 'notes', group: 'folder', statuses: [], domains: ['PERSONAL'] });
  const rows = build(merged, view, '', undefined, false, {}).rows;
  assert.deepEqual(rows.slice(0, 3).map(r => r.key), ['review', 'review/note:p', 'review/note:w']);
  // Folders keep the proposal in place too (keys stay unique); Recent lists it only at the top.
  for (const group of ['folder', 'recent'] as const) {
    const built = build(merged, { ...view, type: 'both', group }, '', undefined, false, {}).rows;
    assert.equal(new Set(built.map(r => r.key)).size, built.length);
    assert.equal(built.filter(r => r.type === 'note' && r.note.id === 'p').length, group === 'folder' ? 2 : 1);
  }
});
