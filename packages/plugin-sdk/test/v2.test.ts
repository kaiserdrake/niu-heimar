import assert from 'node:assert/strict';
import test from 'node:test';
import { HubError, type PluginClient } from '../src/v2/client.js';
import {
  APP_SHORTCUTS, createByteBudget, createRateLimiter, createRequestGate, isSafePackagePath, pressMatches, shortcutPress, LIMITS, parseManifestText,
  parseManifestV2, SDK_VERSION, type FrameMethod, type SessionRef,
} from '../src/v2/index.js';
import { createTestHost } from '../src/v2/testHost.js';
import pkg from '../package.json' with { type: 'json' };

const manifest = {
  id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 2, entry: 'index.html',
  domains: ['PERSONAL', 'WORK'],
  capabilities: [
    'ade:cards', 'storage', 'windows', 'attachments', 'agents:send', 'prompt:attach', 'files:save', 'links:open',
  ],
  network: ['https://media.example.org'],
  commands: [{ id: 'demo', slash: '/demo', title: 'Demo', shortcut: 'Alt+D', args: {} }],
  imageActions: [{ id: 'edit', label: 'Edit' }],
  surfaces: [
    { id: 'card', type: 'card' }, { id: 'editor', type: 'window' },
    { id: 'side', type: 'panel', title: 'Side' }, { id: 'settings', type: 'settings' },
  ],
};
const bad = (patch: object) => {
  const result = parseManifestV2({ ...manifest, ...patch });
  return result.ok ? [] : result.errors;
};

test('the release version matches the package script', () => {
  assert.equal(SDK_VERSION, pkg.version);
});

test('manifest is strict', () => {
  assert.deepEqual(bad({}), []);
  const command = manifest.commands[0];
  for (const patch of [
    { extra: true }, { id: 'No' }, { name: '' }, { name: 'a\u202eb' }, { version: '1' }, { apiVersion: 1 },
    { entry: '../x.html' }, { entry: '/x.html' }, { entry: 'x.js' }, { entry: 'https://x/y.html' },
    { domains: [] }, { domains: ['HOME'] }, { domains: ['WORK', 'WORK'] }, { capabilities: ['shell'] },
    { network: ['http://example.org'] }, { network: ['https://example.org/path'] }, { network: ['https://*.example.org'] },
    { network: ['https://127.0.0.1'] }, { network: ['https://[::1]'] }, { network: ['https://localhost'] },
    { network: ['https://hub.local'] },
    { commands: [{ ...command, run: 1 }] }, { commands: [{ ...command, title: undefined }] },
    { commands: [command, command] }, { commands: [{ ...command, shortcut: 'Ctrl+Space' }] },
    { commands: [{ ...command, shortcut: 'a' }] }, { commands: [{ ...command, shortcut: 'Shift+A' }] },
    { commands: [{ ...command, slash: 'demo' }] }, { commands: [{ ...command, args: null }] },
    { imageActions: [{ id: 'edit', label: 'Edit', run: 1 }] },
    { surfaces: [{ id: 'p', type: 'panel' }] }, { surfaces: [{ id: 'f', type: 'iframe' }] },
    { surfaces: [{ id: 's', type: 'settings' }, { id: 't', type: 'settings' }] },
    { capabilities: [] },
  ]) assert.ok(bad(patch).length, JSON.stringify(patch));
  assert.equal(parseManifestText('{').ok, false);
  assert.equal(parseManifestText(' '.repeat(70_000)).ok, false);
  for (const path of ['../a', 'a/../b', '/a', 'a//b', 'C:/a', 'a\\b', 'a/.', '']) assert.equal(isSafePackagePath(path), false, path);
  assert.ok(isSafePackagePath('assets/kanji/日.svg'));
});

const session: SessionRef = { id: 's', domain: 'PERSONAL' };
const state = { session, forwardShortcuts: APP_SHORTCUTS };
const parsed = () => {
  const result = parseManifestV2(manifest);
  assert.ok(result.ok);
  return result.manifest;
};
const request = (method: string, params: unknown, extra: object = {}) =>
  ({ v: 2, kind: 'request', id: 1, method, params, session, ...extra });
const code = (result: ReturnType<ReturnType<typeof createRequestGate>['request']>) => result.ok ? 'ok' : result.error.code;

test('gate checks shape, size, capability, frame, surface and session', () => {
  const unlimited = { allow: () => true };
  const background = createRequestGate({ manifest: parsed(), frame: { role: 'background' }, limiter: unlimited });
  const run = (method: FrameMethod | string, params: unknown, extra?: object, current = state) =>
    code(background.request(request(method, params, extra), current));
  assert.equal(run('storage.set', { key: 'a', value: { b: [1] } }), 'ok');
  assert.equal(run('host.shell', {}), 'bad_request');
  assert.equal(run('toString', {}), 'bad_request');
  assert.equal(run('storage.get', { key: 'a', more: 1 }), 'bad_request');
  assert.equal(run('storage.set', { key: 'a', value: JSON.parse('{"__proto__":1}') }), 'bad_request');
  assert.equal(run('storage.set', { key: 'a', value: 'x'.repeat(LIMITS.storageValueBytes) }), 'too_large');
  assert.equal(run('storage.set', { key: 'a', value: 'x'.repeat(LIMITS.requestJsonBytes) }), 'too_large');
  assert.equal(run('storage.set', { key: 'a', value: new Blob(['x']) }), 'bad_request');
  assert.equal(run('window.setCloseGuard', { enabled: true }), 'bad_request');
  assert.equal(run('viewState.set', { state: 1 }), 'bad_request');
  assert.equal(run('card.publish', { card: { id: 'c', title: 'C', surface: { id: 'editor' } } }), 'not_found');
  assert.equal(run('card.publish', { card: { id: 'c', title: 'C', images: [{ source: 'https://evil.example/a.png' }] } }), 'bad_request');
  assert.equal(run('card.publish', { card: { id: 'c', title: 'C', images: [{ source: 'data:image/svg+xml;base64,AA==' }] } }), 'bad_request');
  assert.equal(run('card.publish', { card: { id: 'c', title: 'C', images: [{ source: new Blob(['x'], { type: 'image/png' }) }] } }), 'ok');
  assert.equal(run('link.open', { url: 'javascript:alert(1)' }), 'bad_request');
  assert.equal(run('link.open', { url: 'https://user@example.org/' }), 'bad_request');
  assert.equal(run('agents.send', { herdrId: 'a', message: 'hi', skillSlug: 'review' }), 'capability');
  assert.equal(run('notify', { message: 'x' }, { session: null }), 'ok');
  assert.equal(run('storage.keys', {}, { session: null }), 'session');
  assert.equal(run('storage.keys', {}, { session: { ...session, id: 'old' } }), 'session');
  assert.equal(run('storage.keys', {}, { session: { ...session, domain: 'WORK' } }), 'session');
  const extras = { id: 's', domain: 'EXTRAS' as const };
  assert.equal(run('storage.keys', {}, { session: extras }, { ...state, session: extras }), 'session');
  assert.equal(code(background.request({ v: 1 }, state)), 'bad_request');

  const bare = createRequestGate({ manifest: { ...parsed(), capabilities: [] }, frame: { role: 'background' } });
  assert.equal(code(bare.request(request('storage.keys', {}), state)), 'capability');
});

test('rate limits refill over time', () => {
  let now = 0;
  const limiter = createRateLimiter(() => now);
  assert.equal([1, 2, 3, 4].filter(() => limiter.allow('notify')).length, 3);
  assert.equal(limiter.allow('storage'), true);
  now += 5_000;
  assert.equal(limiter.allow('notify'), true);
  assert.equal(limiter.allow('notify'), false);
});

test('only listed shortcuts and card frames may send shortcut and resize events', () => {
  const gate = createRequestGate({ manifest: parsed(), frame: { role: 'background' } });
  const press = { key: ' ', code: 'Space', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
  const event = (name: string, data: unknown) => gate.event({ v: 2, kind: 'event', event: name, data }, state);
  assert.ok(event('shortcut', press));
  assert.equal(event('shortcut', { ...press, key: 'Enter', code: 'Enter' }), null);
  assert.equal(event('resize', { height: 10 }), null);
  assert.equal(event('unknown', {}), null);
});

async function withHost(run: (host: ReturnType<typeof createTestHost>) => Promise<void>, options = {}) {
  const host = createTestHost({ manifest, ...options });
  try { await run(host); } finally { host.close(); }
}
const rejectsWith = (code: string) => (error: unknown) => error instanceof HubError && error.code === code;

test('commands get arguments, and calls from an old session are refused', () => withHost(async host => {
  const seen: unknown[] = [];
  let kept!: { notify(message: string): Promise<void> };
  await host.start({ commands: { demo(invocation, hub) { seen.push(invocation); kept = hub; } } });
  assert.equal(await host.runCommandText('/demo add "a b"'), true);
  assert.equal(await host.runCommandText('/other'), false);
  assert.deepEqual(seen, [{ source: 'prompt', label: '/demo', rawArgs: 'add "a b"', args: ['add', 'a b'] }]);
  await host.switchSession({ id: 'next', domain: 'PERSONAL' });
  await assert.rejects(kept.notify('late'), rejectsWith('session'));
}));

test('a failing handler reaches the host', () => withHost(async host => {
  await host.start({ commands: { demo() { throw new Error('boom'); } } });
  await assert.rejects(host.runCommand('demo'), /boom/);
}));

test('image action, window, close guard, messages and view state', () => withHost(async host => {
  const states: boolean[] = [];
  await host.start({
    imageActions: {
      async edit(image, hub) {
        await hub.windows.open({ id: 'w', surfaceId: 'editor', title: 'Edit', data: { image: image.data, id: image.attachmentId! } });
      },
    },
    setup(client) { client.on('window.state', s => states.push(s.open)); },
  });
  await host.runImageAction('edit', new Blob(['png'], { type: 'image/png' }));
  let dirty = true;
  const messages: unknown[] = [];
  const editor = await host.openSurface('editor', { beforeClose: () => !dirty }, 'w');
  const data = editor.data as { image: Blob; id: string };
  assert.equal(await data.image.text(), 'png');
  await editor.setCloseGuard(true);
  assert.equal(await host.requestWindowClose('w'), false);
  await editor.setViewState({ zoom: 2 });
  const panel = await host.openSurface('side', {
    setup(client) { client.on('message', (message) => messages.push(message.data)); },
  });
  assert.equal(await editor.messages.send('hi', { surface: 'side' }), 1);
  await panel.storage.set('x', 1);
  await host.settle();
  assert.deepEqual(messages, ['hi']);
  const again = await host.openSurface('editor', {}, 'w');
  assert.deepEqual(again.viewState, { zoom: 2 });
  dirty = false;
  await editor.attachments.delete(data.id);
  assert.deepEqual(host.deletes, [data.id]);
  await assert.rejects(editor.attachments.delete('att-someone-else'), rejectsWith('not_found'));
  await editor.windows.close('w');
  await host.settle();
  assert.equal(host.windows.size, 0);
  assert.deepEqual(states, [true, false]);
}));

test('agent messages need confirmation and links are asked', async () => {
  const agent = { herdrId: 'a', name: 'A', role: 'dev', provider: 'p', model: 'm', status: 'idle', live: true, blocked: false };
  let answer = false;
  await withHost(async host => {
    const client = await host.start({});
    assert.deepEqual(client.context.agents, [agent]);
    assert.equal(await client.agents.send('a', { message: 'hello' }), false);
    answer = true;
    assert.equal(await client.agents.send('a', { message: 'hello' }), true);
    assert.deepEqual(host.sends, [{ herdrId: 'a', message: 'hello' }]);
    assert.equal(await client.links.open('https://example.org/'), true);
    await client.prompt.attach({ text: 'see' });
    assert.equal(await client.files.save('a.txt', new Blob(['a'])), true);
  }, { agents: [agent], confirm: () => answer });
});

test('card actions, dismissal, activity, resize and ping', () => withHost(async host => {
  const log: string[] = [];
  let client!: PluginClient;
  client = await host.start({
    commands: {
      async demo(_, hub) {
        await hub.cards.publish({ id: 'c', title: 'C', actions: [{ id: 'go', label: 'Go' }], surface: { id: 'card', data: 1 } });
      },
    },
    cardActions: { go: ({ cardId }) => { log.push('go ' + cardId); } },
    setup(plugin) { plugin.on('card.dismiss', ({ cardId }) => log.push('dismiss ' + cardId)); },
  });
  await host.runCommand('demo');
  await host.clickCardAction('c', 'go');
  const frame = await host.openSurface('card', {}, 'c');
  assert.equal(frame.data, 1);
  await client.cards.update('c', { surface: { id: 'card', data: 2 } });
  await host.settle();
  assert.equal(frame.data, 2);
  frame.resize(120);
  frame.resize(140);
  frame.reportActivity();
  frame.reportActivity();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(host.events.filter(e => e.event !== 'started').map(e => [e.event, e.data]),
    [['resize', { height: 120 }], ['activity', {}], ['resize', { height: 140 }]]);
  await host.dismissCard('c');
  assert.deepEqual(log, ['go c', 'dismiss c']);
}));

test('the host reports a frame that never starts or stops answering', async () => {
  const { createHostEndpoint } = await import('../src/v2/host.js');
  const channel = new MessageChannel();
  let unresponsive!: () => void;
  const silent = new Promise<void>(resolve => { unresponsive = resolve; });
  const endpoint = createHostEndpoint({
    port: channel.port1, manifest: parsed(), frame: { role: 'background' }, handlers: {} as never,
    context: () => ({ session, agents: [], skills: [], theme: {} as never, networkAllowed: true, forwardShortcuts: [] }),
    onUnresponsive: () => unresponsive(),
    timeouts: { startMs: 20, pingIntervalMs: 5, pongTimeoutMs: 10 },
  });
  await assert.rejects(endpoint.started, rejectsWith('timeout'));
  await silent;
  endpoint.close();
  channel.port2.close();
});

test('a forwarded shortcut carries the listed keys, never the ones the frame sent', () => {
  const gate = createRequestGate({ manifest: parsed(), frame: { role: 'background' } });
  const none = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  const data = (press: object) => {
    const event = gate.event({ v: 2, kind: 'event', event: 'shortcut', data: { ...none, ...press } },
      { session, forwardShortcuts: [...APP_SHORTCUTS, 'Alt+D'] });
    return event?.event === 'shortcut' ? event.data : null;
  };
  // `code` matches ctrl+shift+l, so `key` could be anything.
  assert.deepEqual(data({ key: 'Enter', code: 'KeyL', ctrlKey: true, shiftKey: true }),
    { key: 'L', code: 'KeyL', ...none, ctrlKey: true, shiftKey: true });
  // And the other way round.
  assert.deepEqual(data({ key: 'Escape', code: 'Enter' }), { key: 'Escape', code: 'Escape', ...none });
  assert.deepEqual(data({ key: 'x', code: 'Space', ctrlKey: true }), { key: ' ', code: 'Space', ...none, ctrlKey: true });
  assert.deepEqual(data({ key: 'Enter', code: 'KeyD', altKey: true }), { key: 'd', code: 'KeyD', ...none, altKey: true });
  for (const shortcut of [...APP_SHORTCUTS, 'alt+1', 'ctrl+f5', 'ctrl+enter'])
    assert.ok(pressMatches(shortcutPress(shortcut), shortcut), shortcut);
});

test('saving and opening links need their capabilities, and uploads have a budget', () => {
  const bare = createRequestGate({ manifest: { ...parsed(), capabilities: [] }, frame: { role: 'background' } });
  assert.equal(code(bare.request(request('file.save', { name: 'a', data: new Blob() }), state)), 'capability');
  assert.equal(code(bare.request(request('link.open', { url: 'https://example.org/' }), state)), 'capability');

  let now = 0;
  const budget = createByteBudget(10, 1000, () => now);
  budget.take(6)();
  const give = budget.take(10);
  assert.throws(() => budget.take(1), { code: 'rate_limited' });
  now = 1000;
  budget.take(9);
  // Giving back from an earlier window adds nothing to this one.
  give();
  assert.throws(() => budget.take(2), { code: 'rate_limited' });
});

test('names that read as 9hub or a built-in plugin are refused', () => {
  for (const patch of [{ name: '9hub' }, { name: 'The 9-HUB team' }, { name: '９ｈｕｂ' }, { name: 'Niu-Heimar' },
    { name: 'Annotate Img' }, { id: '9hub-helper' }]) assert.ok(bad(patch).length, JSON.stringify(patch));
  assert.deepEqual(bad({ name: 'Hub notes' }), []);
});
