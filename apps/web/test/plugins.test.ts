import { getPluginCards, hidePromptCards, publishPluginCard, settleReplyCards } from '../src/plugins/pluginCards.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { matchSlashCommand } from '@9hub/plugin-sdk';
import { createFakeHost } from '@9hub/plugin-sdk/testing';
import type { AgentMessage, PluginManifest } from '@9hub/plugin-sdk';
import { activePlugins, BUILTINS, BUILTIN_PLUGIN_IDS, matchesShortcut, mergePlugins, shortcutBlocked } from '../src/plugins/registry';
import { createHost, type HostState } from '../src/plugins/hostApi';
import { guardPlugin, PluginBoundary } from '../src/plugins/PluginBoundary';
import type { PluginConfig } from '../src/plugins/types';

const config: PluginConfig = { state: {} };
const editor = BUILTINS[0];

test('builtins are valid and duplicate IDs cannot shadow the first manifest', () => {
  assert.deepEqual(BUILTIN_PLUGIN_IDS, ['annotateimg']);
  const rows = mergePlugins(config, 'PERSONAL', [editor, { ...editor, name: 'Duplicate' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].manifest, editor);
  assert.ok(rows[0].active && !rows[0].incompatible);
});

test('builtins respect disabled state and domain restrictions', () => {
  assert.deepEqual(activePlugins(config, 'WORK').map(r => r.manifest.id), [editor.id]);
  assert.deepEqual(activePlugins({ state: { annotateimg: { enabled: false } } }, 'WORK'), []);
  assert.deepEqual(activePlugins({ state: { annotateimg: { domains: ['EXTRAS'] } } }, 'WORK'), []);
  assert.equal(activePlugins(config, 'EXTRAS').length, 1);
  assert.ok(mergePlugins(config, null).every(r => !r.active));
});

test('incompatible rows and collisions stay visible with no active contributions', () => {
  const duplicate = (id: string, fields: object): PluginManifest => ({ ...editor, id,
    commands: [{ id, title: id, run() {}, ...fields }] });
  const rows = mergePlugins(config, 'PERSONAL',
    [editor, duplicate('key', { shortcut: 'a + ALT' }), duplicate('alias', { slash: '/AnnotateImg' }),
      duplicate('slash', { aliases: ['/annotate'] }), { ...editor, id: 'future', apiVersion: 2 }]);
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
  for (const text of ['/ANNOTATE', '/annotateimg']) {
    const match = matchSlashCommand(text, editor.commands!);
    assert.ok(match);
    await match.command.run({ host });
    assert.ok(host.windows.has('editor'));
    host.closeWindow('editor');
  }
  // Opening the editor from an image must not delete the original attachment.
  const file = new File([], 'image.png');
  await editor.imageActions![0].run({ host, image: { file, name: file.name, attachmentId: 'original' } });
  assert.ok(host.windows.has('editor'));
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

test('render and handler failures are isolated', async () => {
  assert.deepEqual(PluginBoundary.getDerivedStateFromError(), { failed: true });
  let failures = 0;
  for (const run of [() => { throw Error(); }, async () => { throw Error(); }, () => {}]) {
    await guardPlugin(run, () => failures++);
  }
  assert.equal(failures, 2);
});

test('a dismissOnReply card closes once its agent has worked and finished', () => {
  const owner = { pluginId: 'annotateimg', sessionId: 'reply', domain: 'PERSONAL' as const };
  const left = () => getPluginCards({ sessionId: 'reply' }).length;
  const agent = (status: string) => [{ herdr_id: 't1', status }];
  publishPluginCard(owner, { id: 'sent', title: 'Sent', placement: 'inline', targetHerdrId: 't1', dismissOnReply: true });
  // Still idle from before the message arrived, then working, then waiting on the user.
  for (const status of ['idle', 'working', 'blocked']) settleReplyCards(agent(status));
  assert.equal(left(), 1);
  settleReplyCards(agent('idle'));
  assert.equal(left(), 0);
});

test('a prompt closes the unpinned dismissOnPrompt cards shown under that agent', () => {
  const owner = { pluginId: 'annotateimg', sessionId: 'prompted', domain: 'PERSONAL' as const };
  let dismissed = 0;
  const add = (id: string, extra: object = {}, sessionId = 'prompted') => publishPluginCard({ ...owner, sessionId },
    { id, title: id, dismissOnPrompt: true, onDismiss: () => { dismissed += 1; }, ...extra });
  add('lead'); add('pinned', { placement: 'sticky' }); add('worker', { targetHerdrId: 't2' });
  add('plain', { dismissOnPrompt: false }); add('other', {}, 'elsewhere');
  const ids = () => getPluginCards({ sessionId: 'prompted' }).map((record) => record.card.id);

  const toLead = hidePromptCards('prompted', 't1', true);
  // Gone as soon as the prompt is submitted, before the plugin is told.
  assert.deepEqual(ids(), ['pinned', 'worker', 'plain']);
  assert.equal(dismissed, 0);
  add('during'); // published while the prompt is on its way
  toLead(false);
  assert.deepEqual(ids(), ['lead', 'pinned', 'worker', 'plain', 'during']);

  hidePromptCards('prompted', 't2', false)(true);
  assert.deepEqual(ids(), ['lead', 'pinned', 'plain', 'during']);
  const again = hidePromptCards('prompted', 't1', true);
  add('lead'); // published again while hidden: it is a new card and stays
  again(true);
  assert.deepEqual(ids(), ['lead', 'pinned', 'plain']);
  assert.equal(dismissed, 2);
  assert.equal(getPluginCards({ sessionId: 'elsewhere' }).length, 1);
});
