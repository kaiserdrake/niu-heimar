import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/components/notes/Markdown';
import { ONE_DARK_PRO_THEMES } from '../src/theme';
import { parseSettingsHash, settingsHash, toggleDomain, VALID_SETTINGS_TABS } from '../src/components/pluginSettingsModel';

test('settings tabs round trip and unknown tabs fall back', () => {
  for (const tab of VALID_SETTINGS_TABS) assert.deepEqual(parseSettingsHash(settingsHash(tab)), { tab });
  assert.equal(settingsHash('updates'), '#/settings/updates');
  assert.ok(!VALID_SETTINGS_TABS.has('help' as never));
  assert.ok(!VALID_SETTINGS_TABS.has('plugins' as never));
  assert.equal(parseSettingsHash('#/settings/help', 'machines')?.tab, 'machines');
  assert.equal(parseSettingsHash('#/settings/unknown', 'machines')?.tab, 'machines');
  assert.equal(parseSettingsHash('#/workspace/chat'), null);
});

test('row domain edits require explicit WORK selection and preserve other domains', () => {
  const initial = ['PERSONAL', 'EXTRAS'] as const;
  const work = toggleDomain([...initial], 'WORK');
  assert.deepEqual(work, ['PERSONAL', 'EXTRAS', 'WORK']);
  assert.deepEqual(toggleDomain(work, 'PERSONAL'), ['EXTRAS', 'WORK']);
  assert.deepEqual(toggleDomain(work, 'WORK'), initial);
});

test('the guide renders headings, a capability table and escaped fenced examples', () => {
  const text = readFileSync(new URL('../../../docs/PLUGIN_SPEC.md', import.meta.url), 'utf8');
  const html = renderToStaticMarkup(createElement(Markdown, { text, t: Object.values(ONE_DARK_PRO_THEMES)[0] }));
  assert.match(html, /font-bold[^>]*>Create a framework plugin/);
  assert.match(html, /<table/);
  assert.match(html, /agents:send/);
  assert.equal((html.match(/<pre /g) ?? []).length, 3);
  assert.match(html, /\(\) =&gt;/); // the guide has no <script> example, so check escaping on an arrow function
  assert.doesNotMatch(html, /<script>/);
});
