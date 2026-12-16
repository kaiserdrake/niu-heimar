import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settleTypedAnswer, textStillOnInputLine, type AnswerSettleDeps } from '../src/answerSettle.js';

function fake(statusAt: (t: number) => 'blocked' | 'working', screen: string) {
  let clock = 0;
  let enters = 0;
  const deps: AnswerSettleDeps = {
    getStatus: async () => statusAt(clock),
    readText: async () => screen,
    pressEnter: async () => { enters += 1; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  return { deps, enters: () => enters };
}

test('leaves blocked without extra Enter', async () => {
  const f = fake((t) => (t >= 500 ? 'working' : 'blocked'), '> hello');
  const r = await settleTypedAnswer(f.deps, 'hello');
  assert.deepEqual(r, { stillBlocked: false, leftBlocked: true, extraEnter: false });
  assert.equal(f.enters(), 0);
});

test('presses Enter once when text sits on input line, then leaves blocked', async () => {
  const f = fake((t) => (t >= 2000 ? 'working' : 'blocked'), 'dialog\n> my answer');
  const r = await settleTypedAnswer(f.deps, 'my answer');
  assert.equal(r.leftBlocked, true);
  assert.equal(r.extraEnter, true);
  assert.equal(f.enters(), 1);
});

test('stays blocked: reports stillBlocked, Enter at most once', async () => {
  const f = fake(() => 'blocked', '> my answer');
  const r = await settleTypedAnswer(f.deps, 'my answer');
  assert.equal(r.stillBlocked, true);
  assert.equal(f.enters(), 1);
});

test('stays blocked but text not on screen: no Enter', async () => {
  const f = fake(() => 'blocked', 'some dialog');
  const r = await settleTypedAnswer(f.deps, 'my answer');
  assert.equal(r.stillBlocked, true);
  assert.equal(f.enters(), 0);
});

test('textStillOnInputLine only checks the tail', () => {
  const screen = ['my answer', ...Array(10).fill('x')].join('\n');
  assert.equal(textStillOnInputLine(screen, 'my answer'), false);
});
