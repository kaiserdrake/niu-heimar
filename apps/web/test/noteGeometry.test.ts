import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dragGeom, initialGeom } from '../src/lib/noteGeometry';

const vp = { w: 1200, h: 800 };

test('moving and resizing survive a storage round trip', () => {
  const moved = dragGeom(initialGeom(null, 0, vp), 'move', 50, -20, vp);
  const resized = dragGeom(moved, 'se', 80, 40, vp);
  assert.deepEqual(initialGeom(JSON.parse(JSON.stringify(resized)), 2, vp),
    { x: 370, y: 160, w: 640, h: 480, max: false });
});

test('restore fits a smaller viewport even below minimum editor dimensions', () => {
  const saved = { x: 900, y: -40, w: 500, h: 600, max: true };
  assert.deepEqual(initialGeom(saved, 0, { w: 800, h: 400 }),
    { x: 300, y: 0, w: 500, h: 400, max: true });
  assert.deepEqual(initialGeom(saved, 0, { w: 300, h: 150 }),
    { x: 0, y: 0, w: 300, h: 150, max: true });
});

test('invalid stored coordinates fall back to the cascaded default', () => {
  const saved = { ...initialGeom(null, 0, vp), x: NaN };
  assert.deepEqual(initialGeom(saved, 1, vp), { x: 344, y: 204, w: 560, h: 440, max: false });
});
