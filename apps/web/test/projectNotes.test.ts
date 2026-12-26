import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMobileTree, noteMoveTargets, type MobileTreeNode } from '../src/components/notes/noteRows';
import { isProtectedWikiFolder, isWikiNote, noteImages, noteLink } from '../src/lib/noteImages';
import type { TreeNote } from '../src/lib/vaultApi';

const note = (relPath: string, title = relPath.split('/').pop()!.slice(0, -3)) => ({
  id: relPath, title, relPath, domain: relPath.split('/')[0], folder: '', author: 'reviewer',
  archived: false, isProposal: false,
}) as TreeNote;

test('a project notes folder is not treated as wiki', () => {
  const filed = note('PERSONAL/Wiki/Projects/p/notes/review.md');
  assert.equal(isProtectedWikiFolder('Wiki/Projects/p/notes'), false);
  assert.equal(isProtectedWikiFolder('Wiki/Projects/p/notes/sub'), false);
  assert.equal(isProtectedWikiFolder('Wiki/Projects/p'), true);
  assert.equal(isProtectedWikiFolder('Wiki/Projects/notes'), true);
  assert.equal(isWikiNote(filed), false);
  assert.equal(isWikiNote({ ...filed, author: 'wiki-curator' }), true);
  assert.equal(noteLink(filed), '[[review|review]]');
});

test('the mobile tree groups by domain, project and folder, with general Notes at domain level', () => {
  const outline = (nodes: MobileTreeNode[]): unknown[] => nodes.map(node =>
    [`${node.kind}:${node.label}:${node.count}`, ...outline(node.children), ...node.notes.map(n => n.title)]);
  assert.deepEqual(outline(buildMobileTree([
    note('WORK/Notes/w.md'),
    note('PERSONAL/Wiki/Projects/p/index.md'),
    note('PERSONAL/Wiki/projects/p/notes/review.md'),
    note('PERSONAL/Wiki/Projects/p/proposals/plan.md'),
    note('PERSONAL/Wiki/learning/git.md'),
    note('PERSONAL/Notes/todo.md'),
  ], 'PERSONAL')), [
    ['domain:PERSONAL:5',
      ['folder:Notes:1', 'todo'],
      ['folder:Wiki:1', ['folder:learning:1', 'git']],
      ['project:p:3', ['folder:notes:1', 'review'], ['folder:proposals:1', 'plan'], 'index']],
    ['domain:WORK:1', ['folder:Notes:1', 'w']],
  ]);
});

test('every project offers its notes folder as a move target, even before it exists', () => {
  assert.deepEqual(noteMoveTargets(['Notes', 'Wiki', 'Wiki/Projects', 'Wiki/Projects/niu-heimar',
    'Wiki/Projects/niu-heimar/specs', 'Wiki/Projects/p/Notes', 'Wiki/Projects/p']),
  ['Notes', 'Wiki/Projects/niu-heimar/notes', 'Wiki/Projects/p/Notes']);
});

test('a relative image link asks the hub for the folder it names', () => {
  const images = noteImages('PERSONAL', 'PERSONAL/Wiki/Projects/p/notes/review.md');
  const url = new URL(images.resolveImage('../../../../Notes/Assets/d%20e.png')!, 'http://hub');
  assert.equal(url.searchParams.get('source'), 'PERSONAL/Notes/Assets/d e.png');
  const outside = new URL(images.resolveImage('../../../../../WORK/Assets/d.png')!, 'http://hub');
  assert.equal(outside.searchParams.get('source'), null);
});
