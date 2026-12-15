import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/components/notes/Markdown';
import { ONE_DARK_PRO_THEMES } from '../src/theme';
import { parseSettingsHash, settingsHash, toggleDomain, urlPluginForm, VALID_SETTINGS_TABS } from '../src/components/pluginSettingsModel';

test('settings tabs round trip and unknown tabs fall back', () => {
  for (const tab of VALID_SETTINGS_TABS) assert.deepEqual(parseSettingsHash(settingsHash(tab)), { tab });
  assert.equal(settingsHash('updates'), '#/settings/updates');
  assert.ok(!VALID_SETTINGS_TABS.has('help' as never));
  assert.ok(!VALID_SETTINGS_TABS.has('plugins' as never));
  assert.equal(parseSettingsHash('#/settings/help', 'machines')?.tab, 'machines');
  assert.equal(parseSettingsHash('#/settings/unknown', 'machines')?.tab, 'machines');
  assert.equal(parseSettingsHash('#/workspace/chat'), null);
});

test('URL form and row domain edits require explicit WORK selection and preserve other domains', () => {
  const initial = urlPluginForm(' Board ', ' https://example.org ', ['PERSONAL', 'EXTRAS'], false);
  assert.deepEqual(initial, { name: 'Board', url: 'https://example.org', domains: ['PERSONAL', 'EXTRAS'],
    allowedInWork: false, allowSiteStorage: false });
  const work = toggleDomain(initial.domains, 'WORK');
  assert.equal(urlPluginForm(initial.name, initial.url, work, true).allowedInWork, true);
  assert.deepEqual(toggleDomain(work, 'PERSONAL'), ['EXTRAS', 'WORK']);
  assert.deepEqual(toggleDomain(work, 'WORK'), initial.domains);
});

test('the guide renders headings, a capability table and escaped fenced examples', () => {
  const text = readFileSync(new URL('../../../docs/PLUGIN_SPEC.md', import.meta.url), 'utf8');
  const html = renderToStaticMarkup(createElement(Markdown, { text, t: Object.values(ONE_DARK_PRO_THEMES)[0] }));
  assert.match(html, /font-bold[^>]*>Add a plugin/);
  assert.match(html, /<table/);
  assert.match(html, /agents:send/);
  assert.ok((html.match(/<pre /g) ?? []).length >= 5);
  assert.doesNotMatch(html, /<script>/);
});
