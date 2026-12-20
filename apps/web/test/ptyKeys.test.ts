import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { initialPtyKeyState, ptyKeyName, readPtyKeySwitches, stepPtyKeys } from '../src/lib/ptyKeys';

test('prefix routes every documented prefixed binding and consumes unknown keys', () => {
  const keys: Record<string, string> = { c:'new-tab',v:'split-right',s:'split-down',n:'next-tab',p:'previous-tab','1':'tab-1','9':'tab-9',H:'resize-left',J:'resize-down',K:'resize-up',L:'resize-right',x:'choose-session',X:'end-terminal','&':'end-tab',z:'zoom',' ':'next-layout',',':'rename-tab','$':'rename-session','[':'search',d:'leave','?':'help' };
  for (const [key, binding] of Object.entries(keys)) {
    const pref = stepPtyKeys(initialPtyKeyState, 'Ctrl+b', 10);
    const result = stepPtyKeys(pref.state, key, 11);
    assert.equal(result.binding, binding);
    assert.equal(result.consumed, true);
  }
  assert.equal(stepPtyKeys(stepPtyKeys(initialPtyKeyState,'Ctrl+b',0).state,'q',1).consumed, true);
});
test('prefix expires and direct bindings can be disabled', () => {
  assert.equal(stepPtyKeys(stepPtyKeys(initialPtyKeyState,'Ctrl+b',0).state,'c',2001).consumed, false);
  assert.equal(stepPtyKeys(initialPtyKeyState,'Alt+ArrowLeft',0,{ 'focus-left': false }).consumed, false);
});
test('reads niu:ptyKeys safely', () => {
  assert.deepEqual(readPtyKeySwitches({ getItem: () => '{"focus-left":false}' } as Storage), { 'focus-left': false });
  assert.deepEqual(readPtyKeySwitches({ getItem: () => 'bad' } as Storage), {});
});
test('modifier presses leave the prefix alone and a second Ctrl+B passes through', () => {
  const event = { ctrlKey: false, altKey: false, shiftKey: true, metaKey: false, isComposing: false };
  assert.equal(ptyKeyName({ ...event, key: 'Shift' }), null);
  assert.equal(ptyKeyName({ ...event, key: 'H' }), 'H');
  assert.equal(ptyKeyName({ ...event, key: 'ArrowLeft' }), 'Shift+ArrowLeft');
  const prefix = stepPtyKeys(initialPtyKeyState, 'Ctrl+b', 0).state;
  assert.equal(stepPtyKeys(prefix, 'Ctrl+b', 1).consumed, false);
});
