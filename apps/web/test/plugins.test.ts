import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeHost } from '@9hub/plugin-sdk/testing';
import type { AgentMessage, PluginManifest } from '@9hub/plugin-sdk';
import { activePlugins, BUILTINS, BUILTIN_PLUGIN_IDS, matchesShortcut, mergePlugins, shortcutBlocked, slashCommands } from '../src/plugins/registry';
import { createHost, type HostState } from '../src/plugins/hostApi';
import { panelAlert, panelSite } from '../src/plugins/iframe';
import { guardPlugin, PluginBoundary } from '../src/plugins/PluginBoundary';
import type { PluginConfig } from '../src/plugins/types';

const board: PluginConfig['plugins'][number] = {
  id: 'board', name: 'Board', version: '1.0.0', apiVersion: 1,
  domains: ['WORK', 'PERSONAL'], capabilities: ['panels:alert'],
  panels: [{ id: 'tab', type: 'iframe', url: 'https://board.example/' }],
};
const config = { plugins: [board], state: {} };
const editor = BUILTINS[0];

test('builtins are unique, valid and cannot be shadowed by saved entries', () => {
  assert.deepEqual(BUILTIN_PLUGIN_IDS, ['annotateimg']);
  const rows = mergePlugins({ plugins: [board, board, { ...board, id: editor.id }], state: {} }, 'PERSONAL');
  assert.deepEqual(rows.map(r => r.source), ['builtin', 'user']);
  assert.equal(rows[0].manifest, editor);
  assert.equal(rows[1].manifest.panels?.[0].title, 'Board');
  assert.ok(rows.every(r => r.active && !r.incompatible));
  const injected = { ...board, commands: editor.commands };
  assert.equal(mergePlugins({ plugins: [injected], state: {} }, 'PERSONAL')[1].manifest.commands, undefined);
});

test('explicit WORK permission plus domain membership, disabled and narrowed builtin', () => {
  assert.deepEqual(activePlugins(config, 'WORK').map(r => r.manifest.id), [editor.id]);
  const state = { board: { allowedInWork: true }, annotateimg: { enabled: false } };
  assert.deepEqual(activePlugins({ ...config, state }, 'WORK').map(r => r.manifest.id), ['board']);
  assert.deepEqual(activePlugins({ ...config, state: {
    board: { allowedInWork: true, domains: ['PERSONAL'] }, annotateimg: { domains: ['EXTRAS'] },
  } }, 'WORK'), []);
  assert.equal(activePlugins(config, 'EXTRAS').length, 1);
  assert.ok(mergePlugins(config, null).every(r => !r.active));
});

test('incompatible rows and collisions stay visible with no active contributions', () => {
  const duplicate = (id: string, fields: object): PluginManifest => ({ ...editor, id,
    commands: [{ id, title: id, run() {}, ...fields }] });
  const rows = mergePlugins({ plugins: [{ ...board, apiVersion: 2 }], state: {} }, 'PERSONAL',
    [editor, duplicate('key', { shortcut: 'a + ALT' }), duplicate('alias', { slash: '/AnnotateImg' }),
      duplicate('slash', { aliases: ['/annotate'] })]);
  assert.match(rows[1].incompatible!, /shortcut/);
  assert.match(rows[2].incompatible!, /slash/);
  assert.match(rows[3].incompatible!, /slash/);
  assert.match(rows[4].incompatible!, /apiVersion/);
  assert.deepEqual(rows.filter(r => r.active).map(r => r.manifest.id), [editor.id]);
});

test('Alt+A respects IME, modifiers, repeats, physical key and blocked contexts', () => {
  const event = { key: 'a', code: 'KeyA', keyCode: 65, altKey: true, ctrlKey: false,
    shiftKey: false, metaKey: false, repeat: false, isComposing: false };
  const shortcut = editor.commands![0].shortcut!;
  const prompt = { modal: false, terminalOrNote: false, editable: true, prompt: true };
  assert.ok(!shortcutBlocked(prompt));
  assert.ok(shortcutBlocked({ ...prompt, terminalOrNote: true }));
  assert.ok(shortcutBlocked({ ...prompt, modal: true }));
  assert.ok(shortcutBlocked({ ...prompt, prompt: false }));
  assert.ok(matchesShortcut(event, shortcut));
  assert.ok(matchesShortcut({ ...event, key: 'å' }, shortcut));
  for (const change of [{ keyCode: 229 }, { isComposing: true }, { repeat: true }, { altKey: false },
    { shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { key: 'b', code: 'KeyB' }]) {
    assert.ok(!matchesShortcut({ ...event, ...change }, shortcut));
  }
});

test('both slash names and the image action open the editor', async () => {
  const agent = { herdrId: 't1', role: 'lead', provider: 'codex', name: 'Lead', model: '',
    status: 'working', live: true, blocked: false };
  const host = createFakeHost({ agents: [agent] });
  const commands = slashCommands([...editor.commands!], '/ANNO');
  assert.deepEqual(commands.map(c => c.label), ['/annotate', '/annotateimg']);
  for (const command of commands) {
    await command.run({ host });
    assert.ok(host.dialog);
    host.closeDialog();
  }
  // Sending, skills and delete-after-send live in the vendored editor and are tested in vendorAnnotateimg.test.ts.
  const file = new File([], 'image.png');
  await editor.imageActions![0].run({ host, image: { file, name: file.name, attachmentId: 'original' } });
  assert.ok(host.dialog);
  assert.deepEqual(host.deletes, []);
});

test('host locks session, filters targets and skills, checks permissions and separates storage', async () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) } as Storage;
  const agent = { session_id: 'a', herdr_id: 't1', hc_state: 'live', status: 'working' };
  const skill = { id: '1', name: 'Review', slug: '/review', domains_json: '["PERSONAL"]', enabled: 1 };
  const sends: AgentMessage[] = [];
  const state: HostState = {
    session: { id: 'a', domain: 'PERSONAL' }, theme: createFakeHost().theme,
    agents: [agent, { ...agent, session_id: 'b' }, { ...agent, role: 'orchestrator-parked' },
      { ...agent, herdr_id: 't2', status: 'blocked' }] as HostState['agents'],
    skills: [skill, { ...skill, enabled: 0 }, { ...skill, domains_json: '["WORK"]' },
      { ...skill, domains_json: 'bad' }] as HostState['skills'],
    notify() {}, async send(_, input) { sends.push(input); },
  };
  const make = (manifest = editor) => createHost(manifest, () => state, { openDialog() {}, closeDialog() {} }, undefined, store);
  const host = make();
  const message = { message: '/review', attachments: [] };
  assert.deepEqual(host.agents().map(a => [a.live, a.blocked]), [[true, false], [true, true]]);
  assert.deepEqual(host.skills(), [{ id: '1', name: 'Review', slug: '/review' }]);
  await assert.rejects(host.sendToAgent('t2', message), /waiting/);
  await assert.rejects(host.sendToAgent('other', message), /Unknown/);
  await assert.rejects(host.sendToAgent('t1', { ...message, skillSlug: '/missing' }));
  await host.sendToAgent('t1', message);
  await host.sendToAgent('t1', { ...message, skillSlug: '/review' });
  assert.deepEqual(sends, [message, { ...message, skillSlug: '/review' }]);
  const restricted = make({ ...editor, capabilities: [] });
  assert.throws(restricted.agents, /agents:send/);
  assert.throws(restricted.skills, /skills:read/);
  assert.throws(() => restricted.storage.get('k'), /storage/);
  await assert.rejects(restricted.deleteAttachment('id'), /attachments/);
  await assert.rejects(restricted.sendToAgent('t1', message), /agents:send/);
  host.storage.set('k', 'private');
  assert.equal(data.get('niu:plugin:annotateimg:PERSONAL:k'), '"private"');
  state.session = { id: 'b', domain: 'WORK' };
  assert.equal(make().storage.get('k'), undefined);
  assert.equal(host.session(), null);
  assert.deepEqual(host.agents(), []);
  assert.deepEqual(host.skills(), []);
  await assert.rejects(host.sendToAgent('t1', message), /session changed/);
  await assert.rejects(host.deleteAttachment('id'), /session changed/);
});

test('iframe requires external HTTP(S), matching window, exact origin, shape and capability', () => {
  const hub = 'https://hub.example/';
  for (const raw of [hub, 'http://hub.example:8080/', 'https://HUB.example./', 'data:,test', '/relative',
    'javascript:void(0)', 'file:///tmp/test', 'https://user@board.example']) assert.equal(panelSite(raw, hub, true), null);
  const url = board.panels[0].url;
  const site = panelSite(url, hub)!;
  assert.ok(!site.sandbox.includes('allow-same-origin'));
  assert.ok(panelSite(url, hub, true)!.sandbox.includes('allow-same-origin'));
  const frame = {} as Window;
  const event = { source: frame, origin: site.eventOrigin, data: { type: 'niu:title-alert', title: 'Hello' } };
  const read = (changes: Partial<MessageEvent>) => panelAlert({ ...event, ...changes }, frame, site.eventOrigin, board.capabilities);
  assert.equal(read({}), 'Hello');
  assert.equal(read({ data: { type: 'niu:clear-alert' } }), null);
  for (const changes of [{ source: {} as Window }, { source: null }, { origin: 'https://evil.example' }, { origin: hub },
    { data: null }, { data: { type: 'niu:title-alert', title: 3 } }, { data: { type: 'niu:send-prompt' } }]) {
    assert.equal(read(changes), undefined);
  }
  assert.equal(site.eventOrigin, 'null');
  assert.equal(panelSite(url, hub, true)!.eventOrigin, 'https://board.example');
  assert.equal(panelAlert(event, frame, site.eventOrigin, []), undefined);
  assert.equal(panelAlert(event, null, site.eventOrigin, board.capabilities), undefined);
});

test('render and handler failures are isolated', async () => {
  assert.deepEqual(PluginBoundary.getDerivedStateFromError(), { failed: true });
  let failures = 0;
  for (const run of [() => { throw Error(); }, async () => { throw Error(); }, () => {}]) {
    await guardPlugin(run, () => failures++);
  }
  assert.equal(failures, 2);
});
