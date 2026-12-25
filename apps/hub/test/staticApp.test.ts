import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Fastify from 'fastify';
import { compressedCache, staticApp } from '../src/staticApp.js';
import { skipWhileBusy } from '../src/pollGuard.js';

const script = 'console.log("niu");\n'.repeat(200);

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'static-test-'));
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dist, 'help'));
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(dist, 'index.html'), '<p>app</p>');
  fs.writeFileSync(path.join(dist, 'help/index.html'), '<p>help</p>');
  fs.writeFileSync(path.join(dist, 'assets/index-DNuA7xoi.js'), script);
  fs.writeFileSync(path.join(dist, 'icon.png'), 'png');
  const app = Fastify();
  app.setNotFoundHandler(staticApp(dist, () => "frame-src 'self'"));
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true }); });
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ url, headers });
  return { get, dist };
}

test('fingerprinted assets are immutable and compressed as negotiated', async t => {
  const { get } = fixture(t);
  const url = '/assets/index-DNuA7xoi.js';
  const plain = await get(url);
  assert.equal(plain.body, script);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(plain.headers.vary, 'Accept-Encoding');
  const br = await get(url, { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(br.rawPayload).toString(), script);
  const gz = await get(url, { 'accept-encoding': 'br;q=0, gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(gz.rawPayload).toString(), script);
  const png = await get('/icon.png', { 'accept-encoding': 'br' });
  assert.equal(png.headers['content-encoding'], undefined);
  assert.equal(png.headers['cache-control'], 'no-cache');
});

test('pages revalidate, fall back to the app and keep their policy', async t => {
  const { get, dist } = fixture(t);
  for (const url of ['/', '/session/abc', '/assets/gone-AAAAAAAA.js', '/..%2fsecret.txt', '/../secret.txt']) {
    const res = await get(url);
    assert.equal(res.body, '<p>app</p>', url);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(res.headers['content-security-policy'], "frame-src 'self'");
  }
  const redirect = await get('/help');
  assert.equal(redirect.statusCode, 302);
  assert.equal(redirect.headers.location, '/help/');
  assert.equal((await get('/help/')).body, '<p>help</p>');

  const etag = String((await get('/')).headers.etag);
  const unchanged = await get('/', { 'if-none-match': etag });
  assert.equal(unchanged.statusCode, 304);
  assert.equal(unchanged.body, '');
  fs.writeFileSync(path.join(dist, 'index.html'), '<p>next build</p>');
  const changed = await get('/', { 'if-none-match': etag, 'accept-encoding': 'gzip' });
  assert.equal(changed.statusCode, 200);
  assert.equal(zlib.gunzipSync(changed.rawPayload).toString(), '<p>next build</p>');
});

test('compression runs once per key and the cache is bounded', async () => {
  const cached = compressedCache(10);
  let runs = 0;
  const make = () => { runs += 1; return Promise.resolve(Buffer.alloc(6)); };
  await Promise.all([cached('a', make), cached('a', make)]);
  assert.equal(runs, 1);
  await cached('b', make); // over the bound, so "a" is dropped
  await cached('b', make);
  assert.equal(runs, 2);
  await cached('a', make);
  assert.equal(runs, 3);
});

test('a poll tick is dropped while the previous check runs', async () => {
  let runs = 0;
  let release = () => {};
  const tick = skipWhileBusy(() => { runs += 1; return new Promise<void>(resolve => { release = resolve; }); });
  const first = tick();
  await tick();
  assert.equal(runs, 1);
  release();
  await first;
  const second = tick();
  assert.equal(runs, 2);
  release();
  await second;
});
