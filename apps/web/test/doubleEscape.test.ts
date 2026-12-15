import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doubleEscapeDetector } from '../src/lib/doubleEscape';

const key = (k: string, extra: object = {}) =>
  ({ key: k, repeat: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, ...extra });

test('two quick Escapes fire once; slow, held or interrupted presses do not', () => {
  const press = doubleEscapeDetector(400);
  assert.equal(press(key('Escape'), 0), false);
  assert.equal(press(key('Escape'), 200), true);
  assert.equal(press(key('Escape'), 250), false, 'a third press starts over');
  assert.equal(press(key('Escape'), 900), false);
  assert.equal(press(key('Escape', { repeat: true }), 950), false);
  press(key('a'), 1000);
  assert.equal(press(key('Escape'), 1050), false);
});
