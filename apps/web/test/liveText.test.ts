import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LiveText, msUntilExpiry, subscribeClock } from '../src/lib/liveText';

test('every shown age shares one timer, which stops with the last of them', () => {
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    let a = 0;
    let b = 0;
    const stopA = subscribeClock(() => a++);
    const stopB = subscribeClock(() => b++);
    mock.timers.tick(1000);
    assert.deepEqual([a, b], [1, 1]);
    stopA();
    mock.timers.tick(1000);
    assert.deepEqual([a, b], [1, 2]);
    stopB();
    mock.timers.tick(5000);
    assert.deepEqual([a, b], [1, 2]);
    // And starts again for the next one.
    subscribeClock(() => a++)();
  } finally {
    mock.timers.reset();
  }
});

test('live text renders what its reader returns', () => {
  assert.equal(renderToStaticMarkup(createElement(LiveText, { read: () => '3m' })), '3m');
});

test('expiry waits for the next stamp still to expire', () => {
  assert.equal(msUntilExpiry([], 100, 1000), undefined);
  assert.equal(msUntilExpiry([800], 100, 1000), undefined);
  assert.equal(msUntilExpiry([800, 990, 950], 100, 1000), 50);
});
