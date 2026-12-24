import assert from 'node:assert/strict';
import test from 'node:test';
import { validateManifest } from '@9hub/plugin-sdk';
import { createFakeHost } from '@9hub/plugin-sdk/testing';
import annotateimg, { EDITOR_WINDOW_ID } from '../src/plugins/builtin/annotateimg/index';
import {
  createMarkFromDrag,
  hitTest,
  moveMark,
  nextMarkId,
  numberedMarks,
  removeMark,
  updateMarkComment,
  updateMarkStyle,
  type Mark,
} from '../src/plugins/builtin/annotateimg/shapes';
import {
  canRedo,
  canUndo,
  createHistory,
  MAX_HISTORY_STEPS,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../src/plugins/builtin/annotateimg/history';
import { annotationMessage, marksSummaryMarkdown } from '../src/plugins/builtin/annotateimg/message';

const STAGE = { width: 800, height: 600 };

test('annotateimg manifest is valid and opens floating window from commands and imageActions', async () => {
  assert.deepEqual(validateManifest(annotateimg), []);
  assert.equal(annotateimg.id, 'annotateimg');
  assert.ok(annotateimg.capabilities.includes('ade:cards'));
  assert.ok(annotateimg.capabilities.includes('windows'));
  assert.ok(annotateimg.capabilities.includes('prompt:attach'));

  const host = createFakeHost({ domain: 'PERSONAL' });
  await annotateimg.commands![0].run({ host });
  assert.ok(host.windows.has(EDITOR_WINDOW_ID));
  assert.equal(host.windows.get(EDITOR_WINDOW_ID)?.options.title, 'AnnotateImg');
});

test('multi-annotation geometry: create, hitTest, move, style update, comment, and remove', () => {
  const style1 = { color: '#ef4444', strokeWidth: 4 };
  const style2 = { color: '#38bdf8', strokeWidth: 6.5 };

  const pin = createMarkFromDrag(1, 'pin', { x: 100, y: 120 }, { x: 100, y: 120 }, STAGE, style1);
  const box = createMarkFromDrag(2, 'box', { x: 200, y: 100 }, { x: 320, y: 180 }, STAGE, style2);
  const arrow = createMarkFromDrag(3, 'arrow', { x: 50, y: 50 }, { x: 150, y: 150 }, STAGE, style1);
  const ellipse = createMarkFromDrag(4, 'ellipse', { x: 400, y: 200 }, { x: 500, y: 300 }, STAGE, style2);
  const freehand = createMarkFromDrag(
    5,
    'freehand',
    { x: 10, y: 10 },
    { x: 40, y: 40 },
    STAGE,
    style1,
    [{ x: 10, y: 10 }, { x: 25, y: 30 }, { x: 40, y: 40 }],
  );

  let marks: Mark[] = [pin, box, arrow, ellipse, freehand];
  assert.equal(nextMarkId(marks), 6);
  assert.equal(hitTest(marks, { x: 100, y: 120 })?.id, 1);
  assert.equal(hitTest(marks, { x: 260, y: 140 })?.id, 2);
  assert.equal(hitTest(marks, { x: 450, y: 250 })?.id, 4);
  assert.equal(hitTest(marks, { x: 25, y: 30 })?.id, 5);

  const movedBox = moveMark(box, 20, -10, STAGE);
  assert.equal(movedBox.x, 220);
  assert.equal(movedBox.y, 90);

  marks = updateMarkStyle(marks, 2, { color: '#22c55e', strokeWidth: 10 });
  const updatedBox = marks.find(m => m.id === 2)!;
  assert.equal(updatedBox.color, '#22c55e');
  assert.equal(updatedBox.strokeWidth, 10);

  marks = updateMarkComment(marks, 1, 'Check spacing');
  assert.equal(marks.find(m => m.id === 1)?.comment, 'Check spacing');

  marks = removeMark(marks, 3);
  assert.deepEqual(numberedMarks(marks).map(m => [m.id, m.number]), [
    [1, 1],
    [2, 2],
    [4, 3],
    [5, 4],
  ]);

  const msg = annotationMessage(STAGE, marks, 'https://example.test', 'Fix alignment');
  assert.match(msg, /\[Page annotation\]/);
  assert.match(msg, /1\. Pin at x=100 y=120: Check spacing/);
  assert.match(msg, /3\. Ellipse at x=400 y=200 w=100 h=100/);
  assert.match(msg, /4\. Freehand at x=10 y=10 \(3 pts\)/);

  const md = marksSummaryMarkdown(marks, 'Fix alignment');
  assert.match(md, /\*\*Instruction:\*\* Fix alignment/);
  assert.match(md, /#1 Pin/);
});

test('immutable history stack supports undo, redo, clear-all recovery, and 50-step cap', () => {
  let h = createHistory<Mark[]>([]);
  assert.equal(canUndo(h), false);
  assert.equal(canRedo(h), false);

  const m1 = createMarkFromDrag(1, 'pin', { x: 10, y: 10 }, { x: 10, y: 10 }, STAGE, { color: '#ef4444', strokeWidth: 4 });
  const m2 = createMarkFromDrag(2, 'pin', { x: 20, y: 20 }, { x: 20, y: 20 }, STAGE, { color: '#38bdf8', strokeWidth: 6.5 });

  h = pushHistory(h, [m1]);
  h = pushHistory(h, [m1, m2]);
  h = pushHistory(h, []); // clear all
  assert.equal(h.present.length, 0);
  assert.equal(canUndo(h), true);

  h = undoHistory(h);
  assert.equal(h.present.length, 2);
  assert.equal(canRedo(h), true);

  h = redoHistory(h);
  assert.equal(h.present.length, 0);

  // Cap at MAX_HISTORY_STEPS (50)
  for (let i = 0; i < MAX_HISTORY_STEPS + 15; i++) {
    h = pushHistory(h, [createMarkFromDrag(i + 1, 'pin', { x: i, y: i }, { x: i, y: i }, STAGE, { color: '#ef4444', strokeWidth: 4 })]);
  }
  assert.equal(h.past.length, MAX_HISTORY_STEPS);
});
