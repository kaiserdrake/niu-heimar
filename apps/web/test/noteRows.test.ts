import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRows, mergeTrees } from '../src/components/notes/noteRows';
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

const shared = note('loose', 'UNASSIGNED');
const merged = mergeTrees('WORK', new Map([
  ['PERSONAL', tree(note('p', 'PERSONAL'), shared)],
  ['EXTRAS', tree(note('e', 'EXTRAS'), shared, note('old', 'EXTRAS', true))],
  ['WORK', tree(note('w', 'WORK'))],
]));

test('All deduplicates unassigned notes and scopes folder actions and expansion by domain', () => {
  assert.deepEqual(merged.notes.map(n => n.id), ['w', 'p', 'loose', 'e']);
  const rows = buildRows(merged, 'all', 'all', '', undefined, false, {});
  assert.equal(new Set(rows.map(r => r.key)).size, rows.length);
  assert.deepEqual(rows.filter(r => r.type === 'group').map(r => r.label), ['WORK', 'PERSONAL', 'EXTRAS', 'UNASSIGNED']);
  // With PERSONAL active, unsorted notes stay in its section so they can still be filed.
  const personal = mergeTrees('PERSONAL', new Map([['PERSONAL', tree(note('p', 'PERSONAL'), shared)]]));
  assert.deepEqual(personal.sections.get('PERSONAL')!.notes.map(n => n.id), ['p', 'loose']);
  assert.deepEqual(personal.sections.get('UNASSIGNED')!.notes, []);
  const folders = rows.filter(r => r.type === 'folder');
  assert.deepEqual(folders.map(r => r.editable), [true, false, false, false]);
  const collapsed = buildRows(merged, 'all', 'all', '', undefined, false, { [folders[0].key]: false });
  assert.deepEqual(collapsed.filter(r => r.type === 'note').map(r => r.note.id), ['p', 'e', 'loose']);
});

test('Session and Project ignore foreign flags and keep the original folder layout', () => {
  for (const scope of ['session', 'project'] as const) {
    const rows = buildRows(merged, scope, 'all', '', undefined, true, {});
    assert.deepEqual(rows.filter(r => r.type === 'note').map(r => r.note.id), ['w']);
    assert.equal(rows[0].level, 0);
  }
});

test('archive, review and content search combine under the matching domain', () => {
  const search = (archive: boolean) => buildRows(merged, 'all', 'review', 'body', new Set(['old', 'p']), archive, {});
  assert.deepEqual(search(false), []);
  assert.deepEqual(search(true).map(r => r.type === 'note' ? r.note.id : r.label), ['EXTRAS', 'Archived', 'Shared', 'old']);
});
