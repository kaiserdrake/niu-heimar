import assert from 'node:assert/strict';
import test from 'node:test';
import { definePlugin, isCompatible, validateManifest, wrapHost } from '../src/index.js';
import { createFakeHost } from '../src/testing.js';

const manifest = definePlugin({
  id: 'test-plugin', name: 'Test', version: '1.0.0-beta.1+build.02', apiVersion: 1,
  domains: ['PERSONAL', 'WORK', 'EXTRAS'], capabilities: ['agents:send'],
  panels: [{ id: 'preview', title: 'Preview', type: 'component', render: () => null }],
  commands: [{ id: 'open', title: 'Open', slash: '/open', aliases: ['/show'], shortcut: 'Alt+A',
    run({ host }) { host.openDialog(() => null); } }],
});

test('API compatibility and manifest fields', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.ok(isCompatible(manifest));
  assert.equal(isCompatible({ apiVersion: 2 }), false);
  for (const change of [
    { id: 'Bad id' }, { id: '-id' }, { version: '1.0' }, { version: '1.02.3' },
    { version: '1.0.0-01' }, { version: '1.0.0+a..b' }, { apiVersion: 2 },
    { domains: [] }, { domains: ['HOME'] }, { capabilities: ['shell'] },
    { capabilities: ['panels:alert'] },
    { panels: [{ id: 'old', title: 'Old', type: 'iframe', url: 'https://example.org' }] },
    { panels: [{ type: 'component' }] },
    { commands: [null] }, { commands: {} },
  ]) assert.ok(validateManifest({ ...manifest, ...change }).length, JSON.stringify(change));
  assert.ok(validateManifest(null).length);
});

test('command collisions include aliases and normalized shortcuts', () => {
  const errors = validateManifest({ ...manifest, commands: [
    ...manifest.commands, { id: 'open', shortcut: 'alt + a', slash: '/SHOW', aliases: ['/open'] },
  ] });
  assert.equal(errors.length, 4);
  assert.ok(errors.every(error => error.startsWith('Duplicate')));
});

const busy = { herdrId: 'a', name: 'A', role: 'dev', provider: 'mock', model: 'test',
  status: 'working', live: true, blocked: false };
const agents = [busy, { ...busy, herdrId: 'b', blocked: true }];
const skills = [{ id: 's', slug: 'review', name: 'Review' }];
const message = { message: 'Check this', attachments: [] };
const file = new File(['image'], 'demo.png', { type: 'image/png' });

test('records successful operations and simulates send failures', async () => {
  const host = createFakeHost({ agents, skills, domain: 'WORK' });
  assert.deepEqual(host.skills(), skills);
  const attachment = await host.uploadAttachment(file);
  assert.equal(host.uploads[0].session.domain, 'WORK');
  assert.equal(attachment.isImage, true);
  await assert.rejects(host.sendToAgent('b', message), /blocked/);
  await assert.rejects(host.sendToAgent('other', message), /Unknown agent/);
  host.sendError = new Error('offline');
  await assert.rejects(host.sendToAgent('a', message), /offline/);
  assert.deepEqual(host.sends, []);
  assert.deepEqual(host.deletes, []);
  host.sendError = undefined;
  const input = { ...message, attachments: [attachment], skillSlug: 'review' };
  await host.sendToAgent('a', input);
  assert.deepEqual(host.sends, [{ ...input, herdrId: 'a' }]);
  await host.deleteAttachment('original');
  assert.deepEqual(host.deletes, ['original']);
});

test('domain and session locks prevent stale access', async () => {
  const storage = new Map();
  const host = createFakeHost({ agents, storage });
  host.storage.set('color', 'red');
  assert.equal(createFakeHost({ storage }).storage.get('color'), 'red');
  assert.equal(createFakeHost({ storage, domain: 'WORK' }).storage.get('color'), undefined);
  assert.equal(createFakeHost({ storage, pluginId: 'other' }).storage.get('color'), undefined);
  host.switchSession({ id: 'other', domain: 'PERSONAL' });
  await assert.rejects(host.sendToAgent('a', message), /Session/);
  host.switchSession({ id: 'fake', domain: 'WORK' });
  await assert.rejects(host.sendToAgent('a', message), /Session/);
  await assert.rejects(host.uploadAttachment(file), /Session/);
  await assert.rejects(host.deleteAttachment('original'), /Session/);
  assert.throws(() => host.storage.get('color'), /Session/);
  assert.throws(() => host.skills(), /Session/);
});

test('capability checks guard synchronous and asynchronous calls', async () => {
  const host = createFakeHost({ agents, enforceCapabilities: true, capabilities: ['agents:send'] });
  await host.sendToAgent('a', message);
  assert.equal(host.sends.length, 1);
  await assert.rejects(host.uploadAttachment(file), /attachments/);
  await assert.rejects(host.deleteAttachment('original'), /attachments/);
  assert.throws(() => host.skills(), /skills:read/);
  assert.throws(() => host.storage.set('key', 1), /storage/);
  const restricted = wrapHost(host, []);
  assert.throws(() => restricted.agents(), /agents:send/);
  await assert.rejects(restricted.sendToAgent('a', message), /agents:send/);
});

test('v1.1 capabilities, expanded theme tokens, and card/window/prompt:attach enforcement', () => {
  const v11Manifest = definePlugin({
    ...manifest,
    capabilities: ['ade:cards', 'windows', 'prompt:attach'],
  });
  assert.deepEqual(validateManifest(v11Manifest), []);

  const restricted = createFakeHost({ enforceCapabilities: true, capabilities: [] });
  assert.throws(() => restricted.publishCard({ id: 'c1', title: 'Card' }), /ade:cards/);
  assert.throws(() => restricted.updateCard('c1', { title: 'Updated' }), /ade:cards/);
  assert.throws(() => restricted.removeCard('c1'), /ade:cards/);
  assert.throws(() => restricted.clearCards(), /ade:cards/);
  assert.throws(() => restricted.openWindow({ id: 'w1', title: 'Win', render: () => null }), /windows/);
  assert.throws(() => restricted.focusWindow('w1'), /windows/);
  assert.throws(() => restricted.minimizeWindow('w1'), /windows/);
  assert.throws(() => restricted.closeWindow('w1'), /windows/);
  assert.throws(() => restricted.attachToPrompt?.({ text: 'hello' }), /prompt:attach/);

  const host = createFakeHost({
    enforceCapabilities: true,
    capabilities: ['ade:cards', 'windows', 'prompt:attach'],
  });

  // Expanded theme tokens & fontFamily
  assert.equal(typeof host.theme.fontFamily, 'string');
  assert.equal(typeof host.theme.tokens.bgPty, 'string');
  assert.equal(typeof host.theme.tokens.borderSubtle, 'string');
  assert.equal(typeof host.theme.tokens.cyan, 'string');
  assert.equal(typeof host.theme.tokens.green, 'string');
  assert.equal(typeof host.theme.tokens.purple, 'string');
  assert.equal(typeof host.theme.tokens.isLight, 'boolean');

  // ADE cards lifecycle
  const cardHandle = host.publishCard({ id: 'draft', title: 'AnnotateImg', placement: 'bottom', status: 'working' });
  assert.equal(host.cards.get('draft')?.title, 'AnnotateImg');
  cardHandle.update({ badge: '2 marks', placement: 'sticky' });
  assert.equal(host.cards.get('draft')?.badge, '2 marks');
  assert.equal(host.cards.get('draft')?.placement, 'sticky');
  cardHandle.remove();
  assert.equal(host.cards.size, 0);
  host.publishCard({ id: 'a', title: 'A' });
  host.publishCard({ id: 'b', title: 'B' });
  host.clearCards();
  assert.equal(host.cards.size, 0);

  // Floating windows lifecycle
  const states: Array<{ open: boolean; minimized: boolean; focused: boolean }> = [];
  const winHandle = host.openWindow({
    id: 'editor',
    title: 'Editor',
    render: () => null,
    onStateChange: state => states.push(state),
  });
  assert.equal(host.windows.get('editor')?.focused, true);
  winHandle.setHeader({ badge: '3 marks' });
  assert.equal(host.windows.get('editor')?.options.badge, '3 marks');
  winHandle.minimize();
  assert.equal(host.windows.get('editor')?.minimized, true);
  winHandle.restore();
  assert.equal(host.windows.get('editor')?.minimized, false);
  assert.equal(host.windows.get('editor')?.focused, true);
  winHandle.close();
  assert.equal(host.windows.size, 0);
  assert.deepEqual(states, [
    { open: true, minimized: false, focused: true },
    { open: true, minimized: true, focused: false },
    { open: true, minimized: false, focused: true },
    { open: false, minimized: false, focused: false },
  ]);

  // Prompt attachment
  host.attachToPrompt?.({ text: 'See screenshot', focusPrompt: true });
  assert.deepEqual(host.promptAttachments, [{ text: 'See screenshot', focusPrompt: true }]);
});
