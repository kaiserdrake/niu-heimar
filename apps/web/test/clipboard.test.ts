import assert from 'node:assert/strict';
import test from 'node:test';
import { copyTextToClipboard } from '../src/lib/clipboard';

/** A page over plain HTTP: no `navigator.clipboard`, only the selection-based copy. */
function insecurePage(copies: boolean) {
  let copied = '';
  let value = '';
  const ta = {
    style: {},
    set value(v: string) { value = v; },
    setAttribute() {},
    select() {},
    remove() {},
  };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: null,
      body: { appendChild() {} },
      createElement: () => ta,
      execCommand: () => {
        if (copies) copied = value;
        return copies;
      },
    },
  });
  return () => copied;
}

test('copies without the clipboard API', async () => {
  const copied = insecurePage(true);
  assert.equal(await copyTextToClipboard('npm test'), true);
  assert.equal(copied(), 'npm test');
});

test('reports a copy the browser refused', async () => {
  insecurePage(false);
  assert.equal(await copyTextToClipboard('npm test'), false);
});
