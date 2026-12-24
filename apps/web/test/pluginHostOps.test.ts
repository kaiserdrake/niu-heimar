// Windows, attachments, image actions and agent messages of installed plugins.

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { connectPlugin, type PluginClient, type PluginOptions } from '../../../packages/plugin-sdk/src/v2/client';
import type { PluginManifestV2, SessionRef } from '@9hub/plugin-sdk/v2';
import type { SendQuestion } from '../src/plugins/frame/confirm';
import { createFrameManager, type ManagerState } from '../src/plugins/frame/manager';
import type { InstalledPlugin } from '../src/plugins/installedApi';
import { getPluginWindows } from '../src/plugins/pluginWindows';
import type { ChatAttachment } from '../src/types';
import { memory, page } from './pluginPage';

const manifest: PluginManifestV2 = {
  id: 'sketch', name: 'Sketch', version: '1.0.0', apiVersion: 2, entry: 'index.html',
  domains: ['PERSONAL'], capabilities: ['windows', 'attachments', 'agents:send', 'prompt:attach'],
  imageActions: [{ id: 'mark', label: 'Mark up' }],
  surfaces: [{ id: 'board', type: 'window' }],
};

const plugin: InstalledPlugin = {
  id: manifest.id, name: manifest.name, version: '1.0.0', manifest, source: { type: 'folder', path: '/x' },
  pinned: true, fingerprint: 'one', files: 1, unpackedBytes: 1, enabled: true, enabledAt: 1,
  domains: ['PERSONAL'], allowedInWork: false, status: 'ok', assetBase: { PERSONAL: '/plugin-assets/net/' },
  pending: null, previous: null, installedAt: '', updatedAt: '',
};

const personal: SessionRef = { id: 's1', domain: 'PERSONAL' };
const other: SessionRef = { id: 's2', domain: 'PERSONAL' };
const record = (id: string): ChatAttachment => ({
  id, name: id + '.png', mimeType: 'image/png', size: 3, path: '/hub/' + id, url: '/api/attachments/' + id, isImage: true,
});

function harness(t: TestContext) {
  const dom = page();
  const clients: PluginClient[] = [];
  const questions: SendQuestion[] = [];
  const sent: unknown[] = [];
  const deleted: string[] = [];
  const attached: unknown[] = [];
  const answer = { agree: true, before: () => {} };
  let uploads = 0;
  const manager = createFrameManager({
    window: dom.window as never,
    document: dom.document,
    services: {
      storage: memory(), userActive: () => true, saveFile() {}, confirmLink: async () => true,
      confirmSend: async question => { questions.push(question); answer.before(); return answer.agree && question.valid(); },
      uploadAttachment: async () => record('up' + ++uploads),
      deleteAttachment: async (_, id) => void deleted.push(id),
    },
    noteActivity() {}, lockNow() {}, pressShortcut() {},
  });
  function show(session: SessionRef | null, installed = plugin, blocked = false) {
    const state: ManagerState = {
      host: {
        session, skills: [], notify() {},
        agents: [{ herdr_id: 'lead', session_id: 's1', name: 'Lead', role: 'orchestrator', status: blocked ? 'blocked' : 'idle' } as never],
        theme: { tokens: {} as never, fontSize: 13, viewScale: 1 },
      },
      attachToPrompt: input => attached.push(input),
      send: async (id, input) => void sent.push([id, input]),
      installed: [installed],
      loaded: true,
      active: new Map(session && installed.enabled && installed.assetBase[session.domain] ? [[installed.id, installed]] : []),
      shortcuts: [],
    };
    manager.update(state);
    manager.reconcile();
  }
  async function connect(element: any, options: PluginOptions = {}) {
    dom.ready(element);
    const client = await connectPlugin({ ...options, port: element.port, applyTheme: false });
    clients.push(client);
    return client;
  }
  /** A background frame, connected, with the hub bound to the first session. */
  async function background(options: PluginOptions = {}) {
    const run = manager.runImageAction('sketch', 'mark',
      { file: new Blob(['abc'], { type: 'image/png' }), name: 'a.png', record: record('given') }, 'lead');
    assert.ok(run);
    const client = await connect(dom.frames[0], { imageActions: { mark() {} }, ...options });
    await run;
    return client;
  }
  t.after(() => {
    manager.dispose();
    for (const client of clients) client.close();
  });
  return { dom, manager, questions, sent, deleted, attached, answer, show, connect, background };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('an image action gets a copy and an attachment it may use and delete', async t => {
  const { manager, deleted, show, background, attached } = harness(t);
  show(personal);
  const removed: string[] = [];
  let image: any;
  const run = manager.runImageAction('sketch', 'mark',
    { file: new Blob(['abc'], { type: 'image/png' }), name: 'a.png', record: record('held') }, 'lead',
    id => removed.push(id));
  assert.ok(run);
  const client = await background({ imageActions: { mark: value => { image = value; } } });
  await run;
  await settle();
  const hub = client.for(personal);
  assert.deepEqual([image.mimeType, image.data.size, image.targetHerdrId], ['image/png', 3, 'lead']);

  await hub.prompt.attach({ attachmentIds: ['held'], text: 'look' });
  assert.equal(attached.length, 1);
  await assert.rejects(hub.attachments.delete('someone-elses'), { code: 'not_found' });
  await hub.attachments.delete('held');
  assert.deepEqual([deleted, removed], [['held'], ['held']]);
  await assert.rejects(hub.attachments.delete('held'), { code: 'not_found' });

  const uploaded = await hub.attachments.upload(new Blob(['x'], { type: 'image/png' }), 'b.png');
  // Never the hub's path or address.
  assert.deepEqual(Object.keys(uploaded).sort(), ['id', 'isImage', 'mimeType', 'name', 'size']);
  await hub.attachments.delete(uploaded.id);
});

test('a message is sent only after the user confirms exactly that text', async t => {
  const { questions, sent, answer, show, background } = harness(t);
  show(personal);
  const hub = (await background()).for(personal);
  answer.agree = false;
  assert.equal(await hub.agents.send('lead', { message: 'one\r\ntwo' }), false);
  assert.deepEqual([questions[0].message, questions[0].agentName, sent.length], ['one\ntwo', 'Lead', 0]);
  answer.agree = true;
  // The agent limit is 2 at once.
  assert.equal(await hub.agents.send('lead', { message: 'go', attachmentIds: ['given'] }), true);
  assert.equal(sent.length, 1);
  assert.equal(questions[1].attachments[0].name, 'given.png');
});

test('hidden characters, unknown targets and blocked agents are refused without asking', async t => {
  for (const [message, herdrId, blocked, code] of [
    ['run \u{e0041}\u{e0042}', 'lead', false, 'bad_request'],
    ['esc \u001b[Z', 'lead', false, 'bad_request'],
    ['hi', 'nobody', false, 'not_found'],
    ['hi', 'lead', true, 'unavailable'],
  ] as const) {
    await t.test(code + ' ' + JSON.stringify(message), async sub => {
      const { questions, show, background } = harness(sub);
      show(personal);
      const hub = (await background()).for(personal);
      show(personal, plugin, blocked);
      await assert.rejects(hub.agents.send(herdrId, { message }), { code });
      assert.equal(questions.length, 0);
    });
  }
});

test('a session change while the user is asked sends nothing', async t => {
  const { sent, answer, show, background } = harness(t);
  show(personal);
  const hub = (await background()).for(personal);
  answer.before = () => show(other);
  await assert.rejects(hub.agents.send('lead', { message: 'go' }), { code: 'session' });
  assert.equal(sent.length, 0);
});

test('windows open, update and ask before closing; their frames stay with their session', async t => {
  const { dom, manager, show, connect, background } = harness(t);
  show(personal);
  const states: unknown[] = [];
  const client = await background({ setup: c => void c.on('window.state', state => states.push(state)) });
  const hub = client.for(personal);
  await hub.windows.open({ id: 'w1', surfaceId: 'board', title: 'Board', data: { n: 1 } });
  await hub.windows.update('w1', { badge: '2', data: { n: 2 } });
  const [window] = getPluginWindows({ sessionId: 's1' });
  assert.deepEqual([window.options.title, window.options.badge, window.installed],
    ['Board', '2', { pluginName: 'Sketch', surfaceId: 'board', data: { n: 2 } }]);

  const spec = {
    pluginId: 'sketch', surfaceId: 'board', type: 'window' as const, instance: 'w1', session: personal,
    container: dom.container(),
  };
  const source = manager.surfaceSource('sketch', personal);
  assert.ok(manager.mountSurface(spec));
  let allow = false;
  const surface = await connect(dom.frames[1], { beforeClose: () => allow });
  await surface.setCloseGuard(true);
  assert.equal(await window.options.onBeforeClose!(), false);
  allow = true;
  assert.equal(await window.options.onBeforeClose!(), true);

  // Another session of the domain: the frame stays, without a session.
  show(other);
  await settle();
  assert.equal(manager.surfaceSource('sketch', personal), source);
  assert.equal(dom.frames[1].isConnected, true);
  assert.equal(surface.context.session, null);
  show(personal);
  await settle();
  assert.deepEqual(surface.context.session, personal);

  await hub.windows.minimize('w1');
  await settle();
  assert.deepEqual(states.at(-1), { id: 'w1', open: true, minimized: true, focused: false });
  await assert.rejects(hub.windows.focus('nope'), { code: 'not_found' });

  // Turning the plugin off removes its windows.
  show(personal, { ...plugin, enabled: false, assetBase: {} });
  assert.equal(getPluginWindows().length, 0);
});

test('at most four windows are open in a session', async t => {
  const { show, background } = harness(t);
  show(personal);
  const hub = (await background()).for(personal);
  for (const id of ['a', 'b', 'c', 'd']) await hub.windows.open({ id, surfaceId: 'board', title: id });
  await assert.rejects(hub.windows.open({ id: 'e', surfaceId: 'board', title: 'e' }), { code: 'too_large' });
  await hub.windows.open({ id: 'a', surfaceId: 'board', title: 'again' });
  assert.equal(getPluginWindows().length, 4);
});
