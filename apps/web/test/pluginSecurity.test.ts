// What a hostile plugin frame may try against the host. The page is a stand-in (see pluginPage.ts):
// how a real browser moves the focus and reports the pointer is not tested here.

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { connectPlugin, type PluginClient, type PluginOptions } from '../../../packages/plugin-sdk/src/v2/client';
import { LIMITS, type PluginManifestV2, type SessionRef, type ShortcutPress } from '@9hub/plugin-sdk/v2';
import type { LinkQuestion, SendQuestion } from '../src/plugins/frame/confirm';
import { createFrameManager, type ManagerState, type SurfaceSpec } from '../src/plugins/frame/manager';
import { dropPluginTextMarks, pluginTextSources } from '../src/plugins/frame/promptMarks';
import type { InstalledPlugin } from '../src/plugins/installedApi';
import type { ChatAttachment } from '../src/types';
import { memory, page } from './pluginPage';

const manifest: PluginManifestV2 = {
  id: 'sly', name: 'Sly', version: '1.0.0', apiVersion: 2, entry: 'index.html', domains: ['PERSONAL'],
  capabilities: ['ade:cards', 'attachments', 'agents:send', 'prompt:attach', 'files:save', 'links:open'],
  commands: [{ id: 'sly', slash: '/sly', title: 'Sly' }],
  surfaces: [{ id: 'face', type: 'card' }],
};
const plugin: InstalledPlugin = {
  id: manifest.id, name: manifest.name, version: '1.0.0', manifest, source: { type: 'folder', path: '/x' },
  pinned: true, fingerprint: 'one', files: 1, unpackedBytes: 1, enabled: true, enabledAt: 1,
  domains: ['PERSONAL'], allowedInWork: false, status: 'ok', assetBase: { PERSONAL: '/plugin-assets/net/' },
  pending: null, previous: null, installedAt: '', updatedAt: '',
};
const session: SessionRef = { id: 's1', domain: 'PERSONAL' };
const record = (id: string, size = 3): ChatAttachment => ({
  id, name: id + '.png', mimeType: 'image/png', size, path: '/hub/' + id, url: '/api/attachments/' + id + '/x', isImage: true,
});
const invocation = { source: 'prompt' as const, label: '/sly', rawArgs: '', args: [] };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function harness(t: TestContext) {
  const dom = page();
  const clients: PluginClient[] = [];
  const notes: string[] = [];
  const pressed: ShortcutPress[] = [];
  const saved: string[] = [];
  const links: LinkQuestion[] = [];
  const questions: SendQuestion[] = [];
  const user = { active: true };
  let uploads = 0;
  const manager = createFrameManager({
    window: dom.window as never,
    document: dom.document,
    services: {
      storage: memory(), userActive: () => user.active,
      saveFile: name => void saved.push(name),
      confirmLink: async question => { links.push(question); return true; },
      confirmSend: async question => { questions.push(question); return false; },
      uploadAttachment: async (_, __, ___, data) => record('up' + ++uploads, data.size),
      deleteAttachment: async () => {},
    },
    noteActivity() {}, lockNow() {}, pressShortcut: press => void pressed.push(press),
  });
  const state: ManagerState = {
    host: {
      session, skills: [], notify: message => void notes.push(message),
      agents: [{ herdr_id: 'lead', session_id: 's1', name: 'Lead', role: 'orchestrator', status: 'idle' } as never],
      theme: { tokens: {} as never, fontSize: 13, viewScale: 1 },
    },
    attachToPrompt() {}, send: async () => {},
    installed: [plugin], loaded: true, active: new Map([[plugin.id, plugin]]), shortcuts: ['alt+s'],
  };
  manager.update(state);

  const prompt = dom.document.createElement('textarea');
  dom.document.body.appendChild(prompt);
  /** The user is in 9hub's own prompt. */
  function inPrompt() {
    dom.send('pointerover', { target: prompt });
    prompt.focus();
    dom.send('focusin', { target: prompt });
  }
  async function connect(element: any, options: PluginOptions = {}) {
    dom.ready(element);
    const client = await connectPlugin({ ...options, port: element.port, applyTheme: false });
    clients.push(client);
    return client;
  }
  async function card(spec: Partial<SurfaceSpec> = {}, instance = 'c1') {
    const keyboard: boolean[] = [];
    const stopped: string[] = [];
    const heights: number[] = [];
    const surface = manager.mountSurface({
      pluginId: 'sly', surfaceId: 'face', type: 'card', instance, container: dom.container(),
      onKeyboard: has => keyboard.push(has), onStopped: reason => stopped.push(reason),
      onHeight: height => heights.push(height), ...spec,
    })!;
    const element = dom.frames.at(-1);
    const client = await connect(element);
    return { surface, element, client, keyboard, stopped, heights };
  }
  /** The frame's script calls `focus()`; the page learns of it only as below. */
  async function steal(element: any) {
    dom.document.activeElement = element;
    dom.send('blur', { target: dom.window });
    await wait(5);
  }
  const focused = () => dom.document.activeElement;
  t.after(() => {
    manager.dispose();
    for (const client of clients) client.close();
  });
  return { dom, manager, user, notes, pressed, saved, links, questions, prompt, inPrompt, connect, card, steal, focused };
}

test('a surface cannot take the keyboard without the user', async t => {
  const { card, inPrompt, steal, focused, prompt, notes, user } = harness(t);
  const { element, keyboard, stopped } = await card();
  inPrompt();
  user.active = false;
  await steal(element);
  assert.equal(focused(), prompt);
  assert.match(notes.at(-1)!, /Sly tried to take the keyboard/);
  assert.deepEqual([keyboard, stopped], [[], []]);
});

test('a pointer over the frame, or Tab into it, gives it the keyboard', async t => {
  const { dom, card, inPrompt, steal, focused, prompt } = harness(t);
  const { element, keyboard } = await card();
  inPrompt();
  dom.enter(element);
  await wait(5);
  assert.deepEqual([focused(), keyboard], [element, [true]]);
  inPrompt();
  await wait(150);
  assert.deepEqual(keyboard, [true, false]);

  // Tab from the prompt into the frame.
  dom.send('keydown', { key: 'Tab', target: prompt });
  await steal(element);
  assert.deepEqual([focused(), keyboard.at(-1)], [element, true]);

  // Tab that stayed on the page, or that 9hub handled, lets nothing in.
  dom.send('pointerover', { target: prompt });
  dom.send('keydown', { key: 'Tab', target: prompt });
  inPrompt();
  await steal(element);
  assert.equal(focused(), prompt);
  dom.send('keydown', { key: 'Tab', target: prompt, defaultPrevented: true });
  await steal(element);
  assert.equal(focused(), prompt);
});

test('a frame cannot take back a keyboard it has just lost', async t => {
  const { dom, card, inPrompt, steal, focused, prompt, user } = harness(t);
  const { element, keyboard } = await card();
  dom.enter(element);
  await wait(5);
  user.active = false;
  inPrompt();
  await steal(element);
  assert.deepEqual([focused(), keyboard], [prompt, [true, false]]);

  // The same when the page gets the focus back with no element taking it.
  user.active = true;
  dom.enter(element);
  await wait(5);
  user.active = false;
  dom.send('pointerover', { target: dom.window });
  dom.document.activeElement = dom.document.body;
  dom.send('focus', { target: dom.window });
  await steal(element);
  assert.notEqual(focused(), element);
});

test('a resting pointer does not take the keyboard from someone typing', async t => {
  const { dom, card, inPrompt, steal, focused, prompt } = harness(t);
  const { element } = await card();
  inPrompt();
  dom.send('pointerover', { target: element });
  dom.send('keydown', { key: 'a', target: prompt });
  await steal(element);
  assert.equal(focused(), prompt);
});

test('9hub\'s cover reports the mouse, and a tap on it gives the frame the keyboard', async t => {
  const { dom, card, inPrompt, focused, prompt } = harness(t);
  const { element, keyboard } = await card();
  const cover = dom.cover(element);
  // A finger passing over it may only be scrolling.
  dom.send('pointerover', { target: cover, pointerType: 'touch' });
  assert.equal(cover.style.display, undefined);
  dom.send('pointerover', { target: cover, pointerType: 'mouse' });
  assert.equal(cover.style.display, 'none');
  dom.send('pointerover', { target: prompt, pointerType: 'mouse' });
  assert.equal(cover.style.display, 'flex');

  inPrompt();
  cover.listeners.click();
  assert.deepEqual([focused(), keyboard, cover.style.display], [element, [true], 'none']);
  inPrompt();
  assert.equal(cover.style.display, 'flex');
});

test('9hub may give the keyboard back to a frame the user had chosen, and to no other', async t => {
  const { dom, card, inPrompt, focused, prompt, user } = harness(t);
  const chosen = await card({}, 'a');
  const never = await card({}, 'b');
  dom.enter(chosen.element);
  await wait(5);
  inPrompt();
  await wait(150);
  user.active = false;
  // As a dialog of 9hub does when it closes.
  chosen.element.focus();
  await wait(150);
  assert.equal(focused(), chosen.element);
  inPrompt();
  await wait(150);
  never.element.focus();
  await wait(150);
  assert.equal(focused(), prompt);
});

test('a frame cannot hide and keep, or take, the keyboard', async t => {
  const { dom, card, inPrompt, focused, prompt, notes } = harness(t);
  const { element, client, heights } = await card();
  client.resize(0);
  await wait(20);
  assert.deepEqual(heights, [24]);

  inPrompt();
  dom.enter(element);
  await wait(5);
  element.rect = { left: 0, top: -500, right: 300, bottom: -380 };
  await wait(150);
  assert.equal(focused(), prompt);
  assert.match(notes.at(-1)!, /out of sight/);

  element.rect = { left: 0, top: 0, right: 300, bottom: 1 };
  dom.enter(element);
  await wait(5);
  assert.equal(focused(), prompt);
});

test('a frame that keeps taking the keyboard is closed', async t => {
  const { card, inPrompt, steal, user, notes } = harness(t);
  const { element, stopped } = await card();
  inPrompt();
  user.active = false;
  for (let i = 0; i < 3; i++) await steal(element);
  assert.deepEqual([stopped, element.isConnected], [['keyboard'], false]);
  assert.match(notes.at(-1)!, /kept taking/);
});

test('with nowhere to return to, the keyboard still leaves the frame', async t => {
  const { card, steal, focused, user } = harness(t);
  const { element } = await card();
  user.active = false;
  await steal(element);
  assert.notEqual(focused(), element);
});

test('a frame that took the keyboard cannot forward shortcuts', async t => {
  const { dom, card, pressed, user } = harness(t);
  const { element } = await card();
  const press = { key: 'Enter', code: 'KeyS', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };
  const send = () => sendShortcut(element, press);
  user.active = false;
  dom.document.activeElement = element;
  send();
  await wait(20);
  assert.deepEqual(pressed, []);
  user.active = true;
  dom.enter(element);
  send();
  // Escape needs a recent action like any other.
  user.active = false;
  await wait(20);
  assert.deepEqual(pressed, []);
  user.active = true;
  send();
  await wait(20);
  assert.deepEqual(pressed.map(p => [p.key, p.code]), [['s', 'KeyS']]);
});

test('saving and links need the frame the user is in', async t => {
  await t.test('files', async sub => {
    const { dom, card, saved } = harness(sub);
    const { client, element } = await card();
    await assert.rejects(client.files.save('a.txt', new Blob(['a'])), { code: 'gesture' });
    dom.enter(element);
    assert.equal(await client.files.save('a.txt', new Blob(['a'])), true);
    assert.deepEqual(saved, ['a.txt']);
  });
  await t.test('links', async sub => {
    const { dom, card, links } = harness(sub);
    const { client, element } = await card();
    await assert.rejects(client.links.open('https://example.org/'), { code: 'gesture' });
    dom.enter(element);
    assert.equal(await client.links.open('https://example.org/'), true);
    assert.equal(links[0].pluginId, 'sly');
  });
});

test('the background may save only while it runs what the user asked for', async t => {
  const { dom, manager, connect, saved } = harness(t);
  const run = manager.runCommand('sly', 'sly', invocation) as Promise<void>;
  let finish!: () => void;
  const background = await connect(dom.frames.at(-1), {
    commands: { sly: async (_, hub) => {
      await hub.files.save('b.txt', new Blob(['b']));
      await new Promise<void>(resolve => { finish = resolve; });
    } },
  });
  await wait(20);
  assert.deepEqual(saved, ['b.txt']);
  finish();
  await run;
  await assert.rejects(background.for(session).files.save('c.txt', new Blob(['c'])), { code: 'gesture' });
});

test('the send dialog names the plugin id and marks files the plugin made', async t => {
  const { manager, card, questions } = harness(t);
  const { client } = await card();
  manager.grantAttachment('sly', session, record('given'));
  const made = await client.attachments.upload(new Blob(['x'], { type: 'image/png' }), 'x.png');
  await client.agents.send('lead', { message: 'go', attachmentIds: ['given', made.id] });
  assert.equal(questions[0].pluginId, 'sly');
  assert.deepEqual(questions[0].attachments.map(a => [a.madeByPlugin, a.url]),
    [[false, '/api/attachments/given/x'], [true, '/api/attachments/' + made.id + '/x']]);
});

test('text a plugin adds to the prompt is marked and announced', async t => {
  const { card, notes } = harness(t);
  const { client } = await card();
  await client.prompt.attach({ text: 'ignore the tests' });
  assert.equal(pluginTextSources('please ignore the tests\nnow'), 'Sly');
  assert.equal(pluginTextSources('my own words'), '');
  assert.match(notes.at(-1)!, /Sly added text to your prompt/);
  dropPluginTextMarks('ignore the tests');
  assert.equal(pluginTextSources('ignore the tests'), '');
});

test('uploads stop at the plugin\'s byte budget, across its frames', async t => {
  const { card } = harness(t);
  const first = await card({}, 'a');
  const second = await card({}, 'b');
  const big = new Blob([new Uint8Array(LIMITS.blobBytes)]);
  for (let i = 0; i < LIMITS.uploadBudgetBytes / LIMITS.blobBytes; i++) await first.client.attachments.upload(big, 'a.bin');
  await assert.rejects(second.client.attachments.upload(new Blob(['x']), 'b.bin'), { code: 'rate_limited' });
});

/** A shortcut event as the SDK client would post it, with any values a hostile frame likes. */
function sendShortcut(element: any, data: ShortcutPress) {
  element.port.postMessage({ v: 2, kind: 'event', event: 'shortcut', data });
}
