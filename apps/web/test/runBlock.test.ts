import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ONE_DARK_PRO_THEMES } from '../src/theme';

// The chat module imports the lock screen state, which looks at the page when it loads.
Object.assign(globalThis, { window: { location: { port: '' }, addEventListener: () => {}, setInterval: () => 0 }, document: { addEventListener: () => {} } });
const { HerdrRunBlock } = await import('../src/HerdrChat');

const t = Object.values(ONE_DARK_PRO_THEMES)[0];
const render = (props: Partial<ComponentProps<typeof HerdrRunBlock>>) =>
  renderToStaticMarkup(createElement(HerdrRunBlock, { t, ...props })).replace(/<!-- -->/g, '');

test('a run waiting for input shows its own running time', () => {
  const html = render({ status: 'running', agentState: 'blocked', startedAt: Date.now() - 65_000 });
  assert.match(html, /Worked for 1m 5s/);
  assert.match(html, /Waiting for your input/);
});

test('a finished run shows its recorded duration, and none when it took no time', () => {
  assert.match(render({ status: 'done', startedAt: 1000, finishedAt: 4000 }), /Worked for 3s/);
  assert.match(render({ status: 'error', durationMs: 2000 }), /Failed after 2s/);
  assert.doesNotMatch(render({ status: 'done' }), /Worked for/);
});
