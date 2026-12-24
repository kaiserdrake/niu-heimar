import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import {
  changeLines, defaultSwitches, managementText, nameConflicts, sourceInput, switchList,
} from '../src/components/plugins/installedModel';
import { PluginReview, type ReviewProps } from '../src/components/plugins/PluginReview';
import type { InstalledPlugin } from '../src/plugins/installedApi';
import { ONE_DARK_PRO_THEMES } from '../src/theme';
import type { SkillRecord } from '../src/types';

const manifest: PluginManifestV2 = {
  id: 'kanji', name: 'Kanji', version: '1.0.0', apiVersion: 2, entry: 'index.html',
  domains: ['PERSONAL', 'WORK'], capabilities: ['storage', 'ade:cards'], network: ['https://media.example.org'],
  commands: [{ id: 'study', title: 'Study', slash: '/kanji', args: {}, shortcut: 'alt+k' }],
};

const plugin: InstalledPlugin = {
  id: 'kanji', name: 'Kanji', version: '1.0.0', manifest, source: { type: 'link', path: '/srv/kanji' },
  pinned: false, fingerprint: 'f'.repeat(64), files: 3, unpackedBytes: 2048, enabled: false, enabledAt: null,
  domains: [], allowedInWork: false, status: 'ok', assetBase: {}, pending: null, previous: null,
  installedAt: '2026-12-24T00:00:00Z', updatedAt: '2026-12-24T00:00:00Z',
};

const render = (props: Partial<ReviewProps> = {}) => renderToStaticMarkup(createElement(PluginReview, {
  t: Object.values(ONE_DARK_PRO_THEMES)[0], plugin, mode: 'enable', conflicts: () => [], canManage: true, busy: false,
  onEnable() {}, onApprove() {}, onDiscard() {}, onClose() {}, ...props,
}));

test('the review screen shows what the plugin asks for, with WORK off and honest network text', () => {
  const html = render();
  for (const text of ['1.0.0', '/srv/kanji', plugin.fingerprint, 'ade:cards', 'https://media.example.org', '/kanji',
    'PERSONAL, WORK', 'Linked, not pinned', 'not airtight', 'WebRTC', 'Allow in WORK']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /type="checkbox"[^>]*checked/);
  assert.doesNotMatch(html, /no network access/i);
});

test('an update review lists only what is new and cannot be discarded when linked', () => {
  const pending = {
    version: '1.1.0', manifest: { ...manifest, version: '1.1.0' }, source: plugin.source, fingerprint: 'a'.repeat(64),
    files: 3, unpackedBytes: 2048,
    changes: {
      name: [], source: [], capabilities: ['agents:send'], network: [], domains: [], commands: [], shortcuts: [],
      imageActions: [],
    },
  };
  const html = render({ mode: 'update', plugin: { ...plugin, enabled: true, pending } });
  assert.match(html, /1\.0\.0 → 1\.1\.0/);
  assert.match(html, /Capabilities: agents:send/);
  assert.match(html, /Approve update/);
  assert.doesNotMatch(html, /Discard update/);
  assert.deepEqual(changeLines(pending.changes), [{ label: 'Capabilities', values: ['agents:send'] }]);
});

test('WORK is a separate switch', () => {
  assert.deepEqual(defaultSwitches(plugin), { domains: ['PERSONAL'], work: false });
  assert.deepEqual(switchList(['PERSONAL', 'WORK'], false), ['PERSONAL']);
  assert.deepEqual(switchList(['PERSONAL'], true), ['PERSONAL', 'WORK']);
});

test('conflicts cover reserved names, other plugins, skills and shortcuts', () => {
  const skill = { slug: 'kanji', enabled: 1, verified: 0, domains_json: '["PERSONAL","WORK"]' } as unknown as SkillRecord;
  const other = { name: 'Other', commands: [{ slash: '/kanji quiz' }, { shortcut: 'Alt+K' }] };
  const found = nameConflicts(manifest, [other], [skill]);
  assert.deepEqual(found.map(conflict => conflict.effect), ['blocks', 'hides', 'blocks']);
  assert.match(found[1].text, /in PERSONAL\./);
  const reserved = nameConflicts({ ...manifest, commands: [{ id: 'x', title: 'X', slash: '/view' }] }, [], []);
  assert.match(reserved[0].text, /reserved/);
});

test('add form input and pairing messages', () => {
  assert.deepEqual(sourceInput('url', ' https://example.org/a.tgz ', true), { url: 'https://example.org/a.tgz' });
  assert.deepEqual(sourceInput('folder', '~/a/dist', true), { path: '~/a/dist', link: true });
  assert.ok('error' in sourceInput('url', 'http://example.org/a.tgz', false));
  assert.ok('error' in sourceInput('folder', 'dist', false));
  assert.equal(managementText({ available: true }), null);
  assert.match(managementText({ available: false, reason: 'pairing_disabled' })!, /pairing is turned off/);
  assert.match(managementText({ available: false, reason: 'pairing_required' })!, /not paired/);
});
