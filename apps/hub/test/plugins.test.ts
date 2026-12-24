import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { packPlugin } from '@9hub/plugin-sdk/pack';
import { createPairingCode, registerPairing } from '../src/pairing.js';
import { extractArchive } from '../src/plugins/archive.js';
import { downloadPackage, type Transport } from '../src/plugins/download.js';
import { appPageCsp, hubCors, registerInstalledPlugins } from '../src/plugins/index.js';
import { isOwnHostName, isPublicAddress, ownNetworkOrigins } from '../src/plugins/netguard.js';

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Extra {
  capabilities?: string[]; network?: string[]; domains?: string[]; version?: string; id?: string; name?: string;
}

function writePlugin(folder: string, extra: Extra = {}) {
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({
    id: 'tally', name: 'Tally', version: '1.0.0', apiVersion: 2, entry: 'index.html',
    domains: ['PERSONAL', 'WORK'], capabilities: ['storage'], network: ['https://media.example.org'],
    commands: [{ id: 'tally', slash: '/tally', title: 'Count', args: {} }], ...extra,
  }));
  fs.writeFileSync(path.join(folder, 'index.html'), '<!doctype html><script src="assets/main.js"></script>');
  fs.writeFileSync(path.join(folder, 'assets/main.js'), '/* ' + (extra.version ?? '1.0.0') + ' */');
  return folder;
}

/** A ustar entry, for archives that `packPlugin` would never write. */
function entry(name: string, content = '', type = '0', link = '') {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(Buffer.byteLength(content).toString(8).padStart(11, '0') + '\0', 124);
  header.write('00000000000\0', 136);
  header.fill(' ', 148, 156);
  header.write(type, 156);
  header.write(link, 157);
  header.write('ustar\x0000', 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  const body = Buffer.from(content);
  return Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512)]);
}
const tgz = (...entries: Buffer[]) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

test('archives: escapes, links, special files, repeats and size limits are refused', async t => {
  const root = temp(t);
  let n = 0;
  const unpack = (data: Buffer, limits?: Parameters<typeof extractArchive>[2]) => {
    const dir = path.join(root, String(n++), 'out');
    fs.mkdirSync(dir, { recursive: true });
    return extractArchive(data, dir, limits).then(() => dir);
  };
  const ok = await unpack(tgz(entry('./', '', '5'), entry('./assets/', '', '5'), entry('./assets/a.js', 'x')));
  assert.equal(fs.readFileSync(path.join(ok, 'assets/a.js'), 'utf8'), 'x');

  for (const [data, reason] of [
    [tgz(entry('../escape', 'x')), /Unsafe|damaged/],
    [tgz(entry('a/../../escape', 'x')), /Unsafe|damaged/],
    [tgz(entry('/abs', 'x')), /Unsafe|damaged/],
    [tgz(entry('link', '', '2', '/etc/passwd')), /Links/],
    [tgz(entry('a', 'x'), entry('hard', '', '1', 'a')), /Links/],
    [tgz(entry('dev', '', '3')), /Links|damaged/],
    [tgz(entry('pipe', '', '6')), /Links|damaged/],
    [tgz(entry('a', 'x'), entry('a', 'y')), /conflicting/],
    [tgz(entry('a', 'x'), entry('a/b', 'y')), /conflicting/],
    [Buffer.from('plain text'), /Not a .tgz/],
    [gzipSync(tgz(entry('a', 'x'))), /Nested/],
    [gzipSync(Buffer.alloc(2048, 7)), /damaged/],
    [gzipSync(entry('cut', 'x'.repeat(2000)).subarray(0, 700)), /damaged/],
  ] as const) await assert.rejects(unpack(data), reason);
  assert.equal(fs.existsSync(path.join(root, 'escape')), false);

  const limits = { compressedBytes: 1000, unpackedBytes: 100, files: 2 };
  await assert.rejects(unpack(tgz(entry('a', 'x'.repeat(101))), limits), /unpacked size/);
  await assert.rejects(unpack(tgz(entry('a'), entry('b'), entry('c')), limits), /More than 2/);
  await assert.rejects(unpack(gzipSync(Buffer.alloc(5_000_000)), { ...limits, compressedBytes: 10_000 }), /unpacked size/);
  await assert.rejects(unpack(Buffer.alloc(1001, 1), limits), /over the size limit/);
});

const response = (status: number, body = '', location?: string): Transport => async () => ({
  status, location, body: (async function* () { yield Buffer.from(body); })(), close() {},
});

test('downloads: https and public addresses only, on every redirect', async () => {
  assert.equal(String(await downloadPackage('https://example.org/a.tgz', { transport: response(200, 'data') })), 'data');
  for (const url of ['http://example.org/a.tgz', 'file:///etc/passwd', 'https://user:pw@example.org/a',
    'https://127.0.0.1/a', 'https://[::1]/a', 'https://[::ffff:10.0.0.1]/a', 'https://192.168.1.2/a', 'https://2130706433/a'])
    await assert.rejects(downloadPackage(url, { transport: response(200) }), { code: 'url_refused' }, url);
  for (const location of ['http://example.org/b', 'https://10.0.0.1/b', 'https://100.99.64.19/b'])
    await assert.rejects(downloadPackage('https://example.org/a', { transport: response(302, '', location) }),
      { code: 'url_refused' }, location);
  await assert.rejects(downloadPackage('https://example.org/a', { transport: response(302, '', '/a') }), /redirects/);
  await assert.rejects(downloadPackage('https://example.org/a', { transport: response(404) }), /404/);
  await assert.rejects(downloadPackage('https://example.org/a', { transport: response(200, 'long'), maxBytes: 3 }),
    { code: 'too_large' });
  // The real transport refuses a name that resolves to this machine, before connecting.
  await assert.rejects(downloadPackage('https://localhost/a.tgz'), /private network/);
});

test('network guard: reserved ranges and this hub\'s own names', async () => {
  for (const address of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.0.1',
    '192.168.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fd00::1', '64:ff9b::a00:1',
    '2002:a00:1::', '2001:db8::1', 'nonsense']) assert.equal(isPublicAddress(address, []), false, address);
  assert.equal(isPublicAddress('93.184.216.34', []), true);
  assert.equal(isPublicAddress('2606:4700::1111', []), true);
  assert.equal(isPublicAddress('93.184.216.34', ['93.184.216.34']), false);
  assert.equal(isOwnHostName('localhost'), true);
  assert.equal(isOwnHostName(os.hostname().split('.')[0] + '.tail.ts.net'), true);
  assert.equal(isOwnHostName('hub.example', 'hub.example:9082'), true);
  assert.equal(isOwnHostName('media.example.org'), false);
  const resolve = async (name: string) => name === 'rebind.example' ? ['127.0.0.1'] : ['192.168.7.7'];
  assert.deepEqual(await ownNetworkOrigins(['https://rebind.example', 'https://nas.example'], undefined, resolve),
    ['https://rebind.example']);
});

async function hub(t: TestContext, transport?: Transport) {
  const root = temp(t);
  const stateDir = path.join(root, 'state');
  const saved = { state: process.env.NIU_STATE_DIR, mode: process.env.NIU_PAIRING_MODE };
  process.env.NIU_STATE_DIR = stateDir;
  delete process.env.NIU_PAIRING_MODE;
  const changes: string[] = [];
  const app = Fastify();
  t.after(async () => {
    await app.close();
    for (const [key, value] of [['NIU_STATE_DIR', saved.state], ['NIU_PAIRING_MODE', saved.mode]] as const)
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  await app.register(cors, () => hubCors());
  registerPairing(app);
  registerInstalledPlugins(app, { stateDir, transport, resolve: async () => [], onChange: id => changes.push(id) });
  await app.ready();

  const { code } = await createPairingCode();
  const redeemed = await app.inject({ method: 'POST', url: '/api/pair/redeem', payload: { code } });
  const cookie = String(redeemed.headers['set-cookie']).split(';')[0];
  type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
  const call = async (method: Method, url = '', body?: unknown, headers: Record<string, string> = { cookie }) => {
    const res = await app.inject({
      method, url: '/api/plugins/installed' + url, headers: { host: 'localhost:8765', ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: res.statusCode, body: res.json() as any };
  };
  const file = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers: { host: 'hub.test:9082', origin: 'null', 'sec-fetch-site': 'cross-site', ...headers } });
  return { app, call, file, changes, root, stateDir, cookie };
}

test('the API cannot be loaded into a sandboxed frame', async t => {
  const app = Fastify();
  registerInstalledPlugins(app, { stateDir: temp(t) });
  app.get('/api/thing', async () => 'ok');
  app.get('/mcp/:id', async () => 'ok');
  app.get('/elsewhere', async () => 'ok');
  t.after(() => app.close());
  const status = async (url: string, headers: Record<string, string>) =>
    (await app.inject({ url, headers })).statusCode;
  const framed = { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' };
  for (const url of ['/api/thing', '/%61pi/thing', '/mcp/x', '/api/plugins/installed'])
    assert.equal(await status(url, framed), 403, url);
  // Plugin files, other pages, previews opened in a tab, 9hub's own requests and non-browsers.
  assert.equal(await status('/elsewhere', framed), 200);
  assert.equal(await status('/plugin-assets/nope/index.html', framed), 404);
  assert.equal(await status('/api/thing', { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' }), 200);
  assert.equal(await status('/api/thing', { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe' }), 200);
  assert.equal(await status('/api/thing', {}), 200);
  const page = (host: string) => appPageCsp({ headers: { host }, protocol: 'http' } as never);
  assert.equal(page('hub.example:9082'), 'frame-src hub.example:9082/plugin-assets/');
  assert.equal(page('[::1]:9082'), "frame-src 'self'");
  assert.equal(page('a;script-src *'), "frame-src 'self'");
});

test('changes need a paired browser and a JSON object', async t => {
  const { call, root, app, cookie } = await hub(t);
  const folder = writePlugin(path.join(root, 'src'));
  // A command-line call from the hub machine: no cookie, no browser headers.
  const direct = await call('POST', '', { path: folder }, {});
  assert.deepEqual([direct.status, direct.body.code], [401, 'pairing_required']);
  for (const [method, url] of [['PATCH', '/tally'], ['POST', '/tally/update'], ['POST', '/tally/approve'],
    ['DELETE', '/tally/pending'], ['POST', '/tally/rollback'], ['DELETE', '/tally']] as const)
    assert.equal((await call(method, url, {}, {})).status, 401, method + ' ' + url);
  assert.deepEqual((await call('GET', '', undefined, {})).body.management, { available: false, reason: 'pairing_required' });
  const form = await app.inject({
    method: 'POST', url: '/api/plugins/installed', payload: JSON.stringify({ path: folder }),
    headers: { cookie, host: 'localhost:8765', 'content-type': 'text/plain' },
  });
  assert.equal(form.statusCode, 400);
  process.env.NIU_PAIRING_MODE = 'off';
  assert.equal((await call('POST', '', { path: folder })).status, 403);
  assert.equal((await call('GET')).body.plugins.length, 0);
});

test('install, enable, serve, WORK switch and disable', async t => {
  const { call, file, root, app, stateDir, cookie, changes } = await hub(t);
  const folder = writePlugin(path.join(root, 'src'));
  fs.writeFileSync(path.join(folder, '.env'), 'x');
  const added = await call('POST', '', { path: folder });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const { fingerprint } = added.body.plugin;
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual([added.body.plugin.enabled, added.body.plugin.assetBase, added.body.plugin.domains], [false, {}, []]);
  assert.equal((await call('POST', '', { path: folder })).body.code, 'duplicate_id');

  assert.equal((await call('PATCH', '/tally', { enabled: true })).body.code, 'fingerprint_mismatch');
  assert.equal((await call('PATCH', '/tally', { domains: ['WORK'] })).body.code, 'work_not_allowed');
  assert.equal((await call('PATCH', '/tally', { domains: ['EXTRAS'] })).body.code, 'domain_not_declared');
  const enabled = (await call('PATCH', '/tally', { enabled: true, fingerprint })).body.plugin;
  assert.deepEqual(enabled.domains, ['PERSONAL']);
  assert.deepEqual(Object.keys(enabled.assetBase), ['PERSONAL']);
  const base = enabled.assetBase.PERSONAL;

  const page = await file(base + 'index.html');
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['access-control-allow-origin'], 'null');
  assert.equal(page.headers['cache-control'], 'no-store');
  const csp = String(page.headers['content-security-policy']);
  assert.ok(csp.includes(`connect-src http://hub.test:9082${base} data: blob: https://media.example.org;`), csp);
  assert.ok(csp.includes(`script-src http://hub.test:9082${base} 'wasm-unsafe-eval';`), csp);
  assert.ok(csp.includes('sandbox allow-scripts'));
  const behindTls = await file(base + 'index.html', { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'a.ts.net' });
  assert.ok(String(behindTls.headers['content-security-policy']).includes(`script-src https://a.ts.net${base}`));
  assert.equal((await file(base + 'index.html', { 'x-forwarded-host': 'a.test; script-src *' })).statusCode, 404);

  const range = await file(base + 'index.html', { range: 'bytes=0-1' });
  assert.deepEqual([range.statusCode, range.body], [206, '<!']);
  assert.equal((await file(base + 'index.html', { range: 'bytes=999-' })).statusCode, 416);

  // Every script arrives whole, behind the WebRTC guard that matches how the browser asked for it.
  // The helper sends an Origin, as module requests do; a classic <script> sends none.
  const classic = await app.inject({ method: 'GET', url: base + 'assets/main.js',
    headers: { host: 'hub.test:9082', range: 'bytes=0-1' } });
  assert.equal(classic.statusCode, 200);
  assert.match(classic.body, /^;\(function\(g\)\{"use strict";delete g\.RTCPeerConnection;.*\}\)\(this\);\/\* 1\.0\.0 \*\/$/);
  const module = await file(base + 'assets/main.js', { origin: 'null' });
  assert.equal(module.body, `import"${base}__9hub_guard.js";/* 1.0.0 */`);
  const guard = await file(base + '__9hub_guard.js', { origin: 'null' });
  assert.equal(guard.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.match(guard.body, /delete window\.RTCPeerConnection;/);
  assert.equal((await file('/plugin-assets/wrong/__9hub_guard.js')).statusCode, 404);
  for (const url of [base + 'missing.js', base, base + 'assets', base + '.env', base + '..%2f..%2fregistry.json',
    '/plugin-assets/wrong/index.html']) assert.equal((await file(url)).statusCode, 404, url);
  assert.equal((await file(base + 'index.html', { origin: 'https://evil.example' })).statusCode, 403);

  // "null" stays refused on every API route, with or without the cookie.
  for (const url of ['/api/plugins/installed', '/api/pair/status']) {
    const res = await app.inject({ method: 'GET', url, headers: { origin: 'null', cookie } });
    assert.notEqual(res.statusCode, 200, url);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  }

  const work = (await call('PATCH', '/tally', { domains: ['PERSONAL', 'WORK'], allowedInWork: true })).body.plugin;
  assert.deepEqual(work.domains, ['PERSONAL', 'WORK']);
  assert.notEqual(work.assetBase.WORK, work.assetBase.PERSONAL);
  const workCsp = String((await file(work.assetBase.WORK + 'index.html')).headers['content-security-policy']);
  assert.ok(!workCsp.includes('media.example.org'), workCsp);
  await call('PATCH', '/tally', { allowedInWork: false });
  assert.equal((await file(work.assetBase.WORK + 'index.html')).statusCode, 404);
  assert.equal((await file(base + 'index.html')).statusCode, 200);

  const off = (await call('PATCH', '/tally', { enabled: false })).body.plugin;
  assert.deepEqual([off.assetBase, off.enabledAt], [{}, null]);
  assert.equal((await file(base + 'index.html')).statusCode, 404);
  assert.ok(changes.length >= 4);
  assert.equal(fs.statSync(path.join(stateDir, 'plugins/registry.json')).mode & 0o777, 0o600);
});

test('bad folders and packages are refused and leave nothing behind', async t => {
  const { call, root, stateDir } = await hub(t);
  const folder = writePlugin(path.join(root, 'src'));
  fs.symlinkSync('/etc/hostname', path.join(folder, 'link'));
  for (const body of [{ path: folder }, { path: folder, link: true }])
    assert.match((await call('POST', '', body)).body.error, /Links/);
  fs.rmSync(path.join(folder, 'link'));
  assert.match((await call('POST', '', { path: stateDir })).body.error, /state folder/);
  assert.match((await call('POST', '', { path: root })).body.error, /state folder/);
  assert.equal((await call('POST', '', { path: 'relative' })).status, 400);
  writePlugin(folder, { id: 'annotateimg' });
  assert.equal((await call('POST', '', { path: folder })).body.code, 'builtin_id');
  writePlugin(folder, { network: ['https://' + os.hostname().split('.')[0].toLowerCase() + '.tail.ts.net'] });
  assert.equal((await call('POST', '', { path: folder })).body.code, 'network_refused');
  writePlugin(folder, { capabilities: ['root'] });
  assert.match((await call('POST', '', { path: folder })).body.error, /Invalid manifest/);
  assert.equal((await call('POST', '', { path: folder, url: 'https://a.example' })).status, 400);
  assert.equal((await call('GET')).body.plugins.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(stateDir, 'plugins/staging')), []);
});

test('release links: new permissions wait for approval, then roll back and remove', async t => {
  let release = Buffer.alloc(0);
  const transport: Transport = async () => ({ status: 200, body: (async function* () { yield release; })(), close() {} });
  const { call, file, root, stateDir } = await hub(t, transport);
  let built = 0;
  const publish = async (extra: Extra) => {
    const folder = writePlugin(path.join(root, 'build' + built++), extra);
    const packed = await packPlugin(folder, { outDir: path.join(root, 'release' + built) });
    release = fs.readFileSync(packed.file);
    return packed.sha256;
  };
  const sha = await publish({});
  const url = 'https://releases.example/tally-1.tgz';
  const v1 = (await call('POST', '', { url })).body.plugin;
  assert.equal(v1.archiveSha256, sha);
  await call('PATCH', '/tally', { enabled: true, fingerprint: v1.fingerprint });
  assert.equal((await call('POST', '/tally/update', {})).body.unchanged, true);
  assert.equal((await call('POST', '/tally/update', { url: 'https://other.example/t.tgz' })).body.code, 'other_source');
  assert.equal((await call('POST', '/tally/rollback', {})).body.code, 'no_previous');

  // Nothing new asked for: applied at once, with the old version kept.
  // Even identical files do not move later updates to another address without approval.
  const moved = 'https://releases.example/someone-else/tally.tgz';
  const elsewhere = (await call('POST', '/tally/update', { url: moved })).body;
  assert.deepEqual([elsewhere.applied, elsewhere.unchanged, elsewhere.plugin.source.url], [false, false, url]);
  assert.deepEqual(elsewhere.plugin.pending.changes.source, [moved]);
  const kept = (await call('POST', '/tally/approve', { fingerprint: v1.fingerprint })).body.plugin;
  assert.deepEqual([kept.source.url, kept.previous, kept.pending], [moved, null, null]);

  await publish({ version: '1.1.0' });
  const shown = (await call('POST', '/tally/update', { url: 'https://releases.example/tally-1.1.tgz' })).body;
  assert.deepEqual([shown.applied, shown.plugin.version], [false, '1.0.0']);
  assert.deepEqual(shown.plugin.pending.changes.source, ['https://releases.example/tally-1.1.tgz']);
  await call('POST', '/tally/approve', { fingerprint: shown.plugin.pending.fingerprint });

  // Nothing new asked for, from the same address: applied at once, with the old version kept.
  await publish({ version: '1.1.1' });
  const same = (await call('POST', '/tally/update', {})).body;
  assert.deepEqual([same.applied, same.plugin.version, same.plugin.previous.version], [true, '1.1.1', '1.1.0']);

  // A new name is asked about, and 9hub's own name is refused.
  await publish({ version: '1.1.2', name: 'Vault Keeper' });
  const renamed = (await call('POST', '/tally/update', {})).body;
  assert.deepEqual([renamed.applied, renamed.plugin.name], [false, 'Tally']);
  assert.deepEqual(renamed.plugin.pending.changes.name, ['Tally → Vault Keeper']);
  await call('DELETE', '/tally/pending');
  // 9hub's own names and built-in ones are refused, by `pack` and by the hub.
  for (const [i, name] of ['9hub', '9-Hub Security', 'AnnotateImg'].entries()) {
    await assert.rejects(publish({ version: '1.1.3', name }), /name: /, name);
    const folder = writePlugin(path.join(root, 'reserved' + i), { id: 'other', name });
    assert.equal((await call('POST', '', { path: folder })).body.code, 'invalid_package', name);
  }

  await publish({ version: '2.0.0', capabilities: ['storage', 'agents:send'], network: ['https://new.example.org'] });
  const waiting = (await call('POST', '/tally/update', {})).body;
  assert.deepEqual([waiting.applied, waiting.plugin.version, waiting.plugin.pending.version], [false, '1.1.1', '2.0.0']);
  assert.deepEqual(waiting.plugin.pending.changes.capabilities, ['agents:send']);
  assert.deepEqual(waiting.plugin.pending.changes.network, ['https://new.example.org']);
  const again = (await call('POST', '/tally/update', {})).body;
  assert.equal(again.plugin.pending.version, '2.0.0');
  waiting.plugin.pending = again.plugin.pending;
  const before = waiting.plugin.assetBase.PERSONAL;
  assert.match((await file(before + 'assets/main.js')).body, /1\.1\.1/);
  assert.equal((await call('POST', '/tally/approve', { fingerprint: v1.fingerprint })).body.code, 'fingerprint_mismatch');
  const approved = (await call('POST', '/tally/approve', { fingerprint: waiting.plugin.pending.fingerprint })).body.plugin;
  assert.deepEqual([approved.version, approved.pending], ['2.0.0', null]);
  assert.match((await file(approved.assetBase.PERSONAL + 'assets/main.js')).body, /2\.0\.0/);
  // The old version's address stops working with it.
  assert.equal((await file(before + 'assets/main.js')).statusCode, 404);

  const rolled = (await call('POST', '/tally/rollback', {})).body.plugin;
  assert.deepEqual([rolled.version, rolled.previous.version, rolled.manifest.capabilities], ['1.1.1', '2.0.0', ['storage']]);
  assert.equal((await file(approved.assetBase.PERSONAL + 'assets/main.js')).statusCode, 404);
  assert.equal((await file(rolled.assetBase.PERSONAL + 'assets/main.js')).statusCode, 200);
  assert.equal(fs.readdirSync(path.join(stateDir, 'plugins/packages/tally')).length, 2);

  assert.equal((await call('DELETE', '/tally', { deletePreferences: true })).status, 200);
  const list = (await call('GET')).body;
  assert.deepEqual([list.plugins, list.purged.map((p: { id: string }) => p.id)], [[], ['tally']]);
  assert.equal(fs.existsSync(path.join(stateDir, 'plugins/packages/tally')), false);
});

test('linked folder: new builds show up, new permissions wait, the folder is never touched', async t => {
  const { call, file, root } = await hub(t);
  const folder = writePlugin(path.join(root, 'linked'));
  const added = (await call('POST', '', { path: folder, link: true })).body.plugin;
  assert.equal(added.pinned, false);
  const enabled = (await call('PATCH', '/tally', { enabled: true, fingerprint: added.fingerprint })).body.plugin;
  const base = enabled.assetBase.PERSONAL;

  writePlugin(folder, { version: '1.1.0' });
  assert.equal((await call('GET')).body.plugins[0].version, '1.1.0');
  assert.match((await file(base + 'assets/main.js')).body, /1\.1\.0/);

  writePlugin(folder, { version: '1.2.0', network: ['https://media.example.org', 'https://more.example.org'] });
  const [waiting] = (await call('GET')).body.plugins;
  assert.deepEqual([waiting.version, waiting.pending.version], ['1.1.0', '1.2.0']);
  assert.ok(!String((await file(base + 'index.html')).headers['content-security-policy']).includes('more.example'));
  const approved = (await call('POST', '/tally/approve', { fingerprint: waiting.pending.fingerprint })).body.plugin;
  assert.equal(approved.version, '1.2.0');
  assert.ok(String((await file(base + 'index.html')).headers['content-security-policy']).includes('more.example'));

  fs.symlinkSync('/etc/hostname', path.join(folder, 'assets/out.txt'));
  assert.equal((await file(base + 'assets/out.txt')).statusCode, 404);
  assert.equal((await call('POST', '/tally/update', {})).body.code, 'linked');
  fs.writeFileSync(path.join(folder, 'manifest.json'), '{');
  const [broken] = (await call('GET')).body.plugins;
  assert.deepEqual([broken.status, broken.assetBase], ['broken', {}]);
  await call('DELETE', '/tally', {});
  assert.ok(fs.existsSync(path.join(folder, 'index.html')));
});
