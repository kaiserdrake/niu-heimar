import assert from 'node:assert/strict';
import test from 'node:test';
import { onBoxBorder, annotationTargets, isAnnotationShortcut, annotationMessage, createMark, moveMark, numberedMarks, resizeMark, scaledSize } from '../src/lib/annotation';

const size = { width: 1600, height: 900 };
const pin = createMark(8, { x: 1210, y: 610 }, null, size);
const box = createMark(4, { x: 520, y: 188 }, { x: 220, y: 140 }, size);

test('fit landscape and portrait without upscaling or rounding a side to zero', () => {
  assert.deepEqual(scaledSize(1600, 900), size);
  assert.deepEqual(scaledSize(3840, 2160), { width: 2560, height: 1440 });
  assert.deepEqual(scaledSize(1, 10000), { width: 1, height: 2560 });
});

test('pins stay on pixels and boxes can extend to the outer boundary', () => {
  assert.deepEqual(moveMark(pin, 900, -999, size), { ...pin, x: 1599, y: 0 });
  assert.deepEqual(moveMark(box, 1500, 900, size), { ...box, x: 1300, y: 852 });
  assert.deepEqual(resizeMark(box, 1500, -60, size), { ...box, width: 1380, height: 1 });
  assert.deepEqual(createMark(4, { x: 1600, y: 900 }, { x: 1700, y: 910 }, size),
    { ...box, x: 1599, y: 899, width: 1, height: 1 });
});

test('deleting a mark closes the numbering gap while preserving identities', () => {
  const remaining = [box, { ...pin, id: 6 }, pin].filter(m => m.id !== 6);
  assert.deepEqual(numberedMarks(remaining).map(m => [m.id, m.number]), [[4, 1], [8, 2]]);
  assert.equal(annotationMessage(size, [{ ...box, comment: 'Overlap' }, pin], ' /home ', ' Spacing '),
    '[Page annotation] The attached screenshot (1600x900 px) has 2 numbered marks.\n' +
    'Page: /home\nOverall: Spacing\n\n1. Box at x=220 y=140 w=300 h=48: Overlap\n' +
    '2. Pin at x=1210 y=610: (no comment)');
});

test('overall alone is sufficient, page alone is not', () => {
  assert.throws(() => annotationMessage(size, [], '/home', '  '));
  assert.equal(annotationMessage(size, [], '', 'Review'),
    '[Page annotation] The attached screenshot (1600x900 px) has 0 numbered marks.\nOverall: Review');
});

test('Alt+A ignores composition, repeats and other modifiers', () => {
  const key = { key: 'a', code: 'KeyA', keyCode: 65, altKey: true, ctrlKey: false,
    metaKey: false, shiftKey: false, isComposing: false, repeat: false };
  assert.ok(isAnnotationShortcut(key));
  for (const override of [{ isComposing: true }, { keyCode: 229 }, { repeat: true },
    { ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { altKey: false }, { key: 'b', code: 'KeyB' }]) {
    assert.equal(isAnnotationShortcut({ ...key, ...override }), false);
  }
});

test('annotation targets exclude parked and foreign agents and require confirmed live terminals', () => {
  const lead = { id: '1', session_id: 's', herdr_id: 't1', name: 'Lead', parent_agent_id: null,
    role: 'orchestrator', provider: 'codex', model: '', status: 'working', hc_state: 'live',
    tokens_in: 0, tokens_out: 0, summary: '' } as const;
  const agents = [lead, { ...lead, session_id: 'other' }, { ...lead, role: 'orchestrator-parked' },
    ...['finished', 'missing', undefined].map(hc_state => ({ ...lead, hc_state }))];
  assert.deepEqual(annotationTargets(agents, 's').map(a => a.live), [true, false, false, false]);
  assert.deepEqual(annotationTargets(agents, ''), []);
});

test('box interiors accept nested marks while the border remains draggable', () => {
  assert.equal(onBoxBorder(box, { x: 350, y: 165 }, 4), false);
  assert.equal(onBoxBorder(box, { x: 217, y: 165 }, 4), true);
  assert.equal(onBoxBorder(box, { x: 519, y: 165 }, 4), true);
  assert.equal(onBoxBorder(box, { x: 350, y: 188 }, 4), true);
  assert.equal(onBoxBorder(box, { x: 800, y: 140 }, 4), false);
  assert.equal(onBoxBorder(pin, pin, 4), false);
});
