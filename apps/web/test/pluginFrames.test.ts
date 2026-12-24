// The host of installed plugin frames, driven by the real SDK client over a real MessageChannel.
// The page is a stand-in with only what the manager touches; the browser's own sandbox is not tested.

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { connectPlugin, type PluginClient } from '../../../packages/plugin-sdk/src/v2/client';
import { type PluginManifestV2, type SessionRef } from '@9hub/plugin-sdk/v2';
import { createFrameManager, type ManagerState } from '../src/plugins/frame/manager';
import { installedRows } from '../src/plugins/frame/rows';
import { applyPurges, pluginStorage } from '../src/plugins/frame/storage';
import type { InstalledPlugin } from '../src/plugins/installedApi';
import { memory, page } from './pluginPage';
import { getPluginCards } from '../src/plugins/pluginCards';
import { mergePlugins } from '../src/plugins/registry';

const manifest: PluginManifestV2 = {
  id: 'tally', name: 'Tally', version: '1.0.0', apiVersion: 2, entry: 'index.html',
  domains: ['PERSONAL', 'WORK'],
  capabilities: ['storage', 'ade:cards', 'prompt:attach', 'files:save', 'links:open'],
  commands: [{ id: 'tally', slash: '/tally', title: 'Count', args: {} }],
  surfaces: [{ id: 'face', type: 'card' }],
};

const installed = (patch: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
  id: manifest.id, name: manifest.name, version: '1.0.0', manifest, source: { type: 'folder', path: '/x' },
  pinned: true, fingerprint: 'one', files: 1, unpackedBytes: 1, enabled: true, enabledAt: 1,
  domains: ['PERSONAL', 'WORK'], allowedInWork: true, status: 'ok',
  assetBase: { PERSONAL: '/plugin-assets/net/', WORK: '/plugin-assets/nonet/' },
  pending: null, previous: null, installedAt: '', updatedAt: '', ...patch,
});

const personal: SessionRef = { id: 's1', domain: 'PERSONAL' };

function harness(t: TestContext) {
  const dom = page();
  const storage = memory();
  const clients: PluginClient[] = [];
  const attached: unknown[] = [];
  const links: string[] = [];
  const activity = { user: false };
  const manager = createFrameManager({
    window: dom.window as never,
    document: dom.document,
    services: {
      storage, userActive: () => activity.user, saveFile() {},
      confirmLink: async ({ url }) => { links.push(url); return true; },
      confirmSend: async () => false,
      uploadAttachment: async () => { throw new Error('unused'); },
      deleteAttachment: async () => {},
    },
    noteActivity() {}, lockNow() {}, pressShortcut() {},
  });
  function show(session: SessionRef | null, plugin = installed()) {
    const state: ManagerState = {
      host: {
        session, skills: [], notify() {},
        agents: [{ herdr_id: 'lead', session_id: 's1', name: 'Lead', role: 'orchestrator' } as never],
        theme: { tokens: {} as never, fontSize: 13, viewScale: 1 },
      },
      attachToPrompt: input => attached.push(input),
      installed: [plugin],
      loaded: true,
      active: new Map(session && plugin.enabled && plugin.assetBase[session.domain] ? [[plugin.id, plugin]] : []),
      shortcuts: [],
    };
    manager.update(state);
    manager.reconcile();
  }
  /** Completes the handshake of a frame the manager has just created. */
  async function connect(element: any, options: Parameters<typeof connectPlugin>[0] = {}) {
    dom.ready(element);
    const client = await connectPlugin({ ...options, port: element.port, applyTheme: false });
    clients.push(client);
    return client;
  }
  t.after(() => {
    manager.dispose();
    for (const client of clients) client.close();
  });
  return { dom, manager, storage, attached, links, activity, show, connect };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('a command starts a sandboxed background frame and runs with limited context', async t => {
  const { dom, manager, storage, show, connect } = harness(t);
  show(personal);
  assert.equal(dom.frames.length, 0);
  const run = manager.runCommand('tally', 'tally', { source: 'prompt', label: '/tally', rawArgs: 'up', args: ['up'] });
  assert.ok(run);
  const [frame] = dom.frames;
  assert.deepEqual([frame.attributes.sandbox, frame.src], ['allow-scripts', '/plugin-assets/net/index.html']);
  let seen: unknown;
  await connect(frame, { commands: { tally: async ({ rawArgs }, hub, client) => {
    await hub.storage.set('count', rawArgs);
    seen = [client.context.session, client.context.agents, client.context.networkAllowed, await hub.storage.get('count')];
  } } });
  await run;
  // Without agents:send the plugin sees no agents.
  assert.deepEqual(seen, [personal, [], true, 'up']);
  assert.equal(storage.getItem('niu:pluginv2:tally:PERSONAL:count'), '"up"');
});

test('a surface loses its session once that is no longer current', async t => {
  const { dom, manager, show, connect } = harness(t);
  show(personal);
  assert.ok(manager.mountSurface({
    pluginId: 'tally', surfaceId: 'face', type: 'card', instance: 'c1', container: dom.container(), data: { n: 1 },
  }));
  const client = await connect(dom.frames[0]);
  assert.deepEqual([client.context.session, client.data], [personal, { n: 1 }]);
  show({ id: 's2', domain: 'PERSONAL' });
  await settle();
  assert.equal(client.context.session, null);
  await assert.rejects(client.for(personal).storage.keys(), { code: 'session' });
  await assert.rejects(client.for({ id: 's2', domain: 'PERSONAL' }).storage.keys(), { code: 'session' });
});

test('WORK gets a new frame at its own address, and a disabled plugin none', async t => {
  const { dom, manager, show } = harness(t);
  const invocation = { source: 'palette' as const, label: '/tally', rawArgs: '', args: [] };
  show(personal);
  void (manager.runCommand('tally', 'tally', invocation) as Promise<void>).catch(() => {});
  show({ id: 'w', domain: 'WORK' });
  assert.equal(dom.frames[0].isConnected, false);
  void (manager.runCommand('tally', 'tally', invocation) as Promise<void>).catch(() => {});
  assert.equal(dom.frames[1].src, '/plugin-assets/nonet/index.html');
  show({ id: 'w', domain: 'WORK' }, installed({ enabled: false, assetBase: {} }));
  assert.equal(dom.frames[1].isConnected, false);
  assert.equal(manager.runCommand('tally', 'tally', invocation), false);
});

test('locking removes every frame and none starts while locked', async t => {
  const { dom, manager, show } = harness(t);
  show(personal);
  const surface = { pluginId: 'tally', surfaceId: 'face', type: 'card' as const, instance: 'c1', container: dom.container() };
  manager.mountSurface(surface);
  const invocation = { source: 'prompt' as const, label: '/tally', rawArgs: '', args: [] };
  const pending = manager.runCommand('tally', 'tally', invocation) as Promise<void>;
  manager.setLocked(true);
  await assert.rejects(pending);
  assert.ok(dom.frames.every(frame => !frame.isConnected));
  assert.equal(manager.mountSurface(surface), null);
  assert.equal(manager.runCommand('tally', 'tally', invocation), false);
  assert.equal(manager.surfaceSource('tally'), undefined);
  manager.setLocked(false);
  assert.ok(manager.mountSurface(surface));
});

test('a second "ready" closes the frame, and other windows are ignored', async t => {
  const { dom, manager, show, connect } = harness(t);
  show(personal);
  const stopped: string[] = [];
  manager.mountSurface({
    pluginId: 'tally', surfaceId: 'face', type: 'card', instance: 'c1', container: dom.container(),
    onStopped: reason => stopped.push(reason),
  });
  const [frame] = dom.frames;
  await connect(frame);
  dom.ready(dom.frames[0].ownerDocument.createElement('iframe'));
  assert.deepEqual(stopped, []);
  dom.ready(frame);
  assert.deepEqual([stopped, frame.isConnected], [['reloaded'], false]);
});

test('cards, prompt text and links are checked by the host', async t => {
  const { dom, manager, attached, links, activity, show, connect } = harness(t);
  show(personal);
  manager.mountSurface({
    pluginId: 'tally', surfaceId: 'face', type: 'card', instance: 'c1', container: dom.container(),
  });
  const client = await connect(dom.frames[0]);

  const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  await client.cards.publish({ id: 'a', title: 'A', status: 'ready', images: [{ source: png }] });
  await client.cards.update('a', { title: 'B', status: undefined });
  const [record] = getPluginCards({ sessionId: 's1' });
  assert.deepEqual([record.card.title, record.card.status, record.installed?.pluginName], ['B', undefined, 'Tally']);
  assert.match(record.card.images![0].src, /^data:image\/png;base64,/);
  await assert.rejects(client.cards.update('none', { title: 'x' }), { code: 'not_found' });
  await assert.rejects(client.cards.publish({ id: 'b', title: 'B', images: [{ source: { attachmentId: 'x' } }] }),
    { code: 'not_found' });

  await assert.rejects(client.prompt.attach({ attachmentIds: ['x'] }), { code: 'not_found' });
  await assert.rejects(client.prompt.attach({ text: 'hi', targetHerdrId: 'elsewhere' }), { code: 'not_found' });
  manager.grantAttachment('tally', personal, { id: 'x', name: 'x.png' } as never);
  await client.prompt.attach({ attachmentIds: ['x'], targetHerdrId: 'lead' });
  assert.equal(attached.length, 1);

  await assert.rejects(client.links.open('https://example.org/'), { code: 'gesture' });
  await assert.rejects(client.files.save('a.txt', new Blob(['a'])), { code: 'gesture' });
  assert.deepEqual(links, []);

  show(personal, installed({ enabled: false, assetBase: {} }));
  assert.deepEqual(getPluginCards({ sessionId: 's1' }), []);
});

test('an allowed link is shown with its host name encoded', async t => {
  const { dom, manager, links, activity, show, connect } = harness(t);
  show(personal);
  manager.mountSurface({
    pluginId: 'tally', surfaceId: 'face', type: 'card', instance: 'c1', container: dom.container(),
  });
  const client = await connect(dom.frames[0]);
  activity.user = true;
  dom.enter(dom.frames[0]);
  assert.equal(await client.links.open('https://exämple.org/a'), true);
  assert.deepEqual(links, ['https://xn--exmple-cua.org/a']);
});

test('built-in plugins keep their names, then the plugin enabled first', () => {
  const builtins = mergePlugins({ state: {} }, 'PERSONAL');
  const plugin = (id: string, slash: string, enabledAt: number | null) => installed({
    id, name: id, enabledAt, enabled: enabledAt !== null,
    manifest: { ...manifest, id, name: id, commands: [{ id, slash, title: id }] },
  });
  const rows = installedRows(
    [plugin('late', '/x', 3), plugin('first', '/x', 2), plugin('taken', '/annotate', 1), plugin('off', '/x', null)],
    builtins, 'PERSONAL');
  assert.deepEqual(rows.map(row => [row.plugin.id, row.active]),
    [['late', false], ['first', true], ['taken', false], ['off', false]]);
  assert.match(rows[0].incompatible!, /already used by first/);
  assert.match(rows[3].incompatible!, /already used by first/);
  assert.ok(installedRows([plugin('first', '/x', 2)], builtins, 'EXTRAS').every(row => !row.active));
});

test('a purge deletes a removed plugin\'s preferences once', () => {
  const storage = memory();
  pluginStorage('tally', 'PERSONAL', storage).set('a', 1);
  pluginStorage('tally', 'WORK', storage).set('b', 2);
  pluginStorage('other', 'WORK', storage).set('c', 3);
  applyPurges([{ id: 'tally', at: 'then' }], storage);
  assert.deepEqual(pluginStorage('tally', 'PERSONAL', storage).keys(), []);
  assert.deepEqual(pluginStorage('tally', 'WORK', storage).keys(), []);
  assert.deepEqual(pluginStorage('other', 'WORK', storage).keys(), ['c']);
  pluginStorage('tally', 'PERSONAL', storage).set('a', 1);
  applyPurges([{ id: 'tally', at: 'then' }], storage);
  assert.deepEqual(pluginStorage('tally', 'PERSONAL', storage).keys(), ['a']);
});
