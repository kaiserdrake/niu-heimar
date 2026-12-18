import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { BUILTIN_PLUGIN_IDS, registerPluginRoutes } from '../src/pluginRoutes.js';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-test-'));
  const file = path.join(dir, 'plugins.json');
  const app = Fastify();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true }); });
  fs.writeFileSync(path.join(dir, 'plugins.example.json'), '{"plugins":[]}');
  registerPluginRoutes(app, dir);
  const call = (method: 'POST'|'GET'|'PATCH'|'DELETE', payload?: object, id = '') =>
    app.inject({ method, url: '/api/plugins' + (id ? '/' + id : ''), payload });
  return { call, file };
}

test('built-in plugin patches merge and persist across reads', async t => {
  const { call, file } = fixture(t);
  assert.ok(BUILTIN_PLUGIN_IDS.includes('annotateimg'));
  assert.deepEqual((await call('GET')).json(), { plugins: [], state: {} });
  const patch = async (payload: object) => (await call('PATCH', payload, 'annotateimg')).json().state.annotateimg;
  assert.deepEqual(await patch({ enabled: false }), { enabled: false });
  const work = { domains: ['WORK'], allowedInWork: true };
  assert.deepEqual(await patch(work), { enabled: false, ...work });
  assert.deepEqual(await patch({ enabled: true }), { enabled: true, ...work });
  const personal = { domains: ['PERSONAL', 'EXTRAS'], allowedInWork: false };
  await patch(personal);
  const expected = { plugins: [], state: { annotateimg: { enabled: true, ...personal } } };
  assert.deepEqual((await call('GET')).json(), expected);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), expected);
});

test('rejects invalid state, unknown plugins and removed routes', async t => {
  const { call, file } = fixture(t);
  for (const bad of [{}, { domains: 'WORK' }, { domains: ['OTHER'] }, { domains: ['WORK', 'WORK'] },
    { allowedInWork: 1 }, { allowSiteStorage: true }, { enabled: 'true' }, { code: 'x' }]) {
    assert.equal((await call('PATCH', bad, 'annotateimg')).statusCode, 400);
  }
  assert.equal((await call('PATCH', { enabled: false }, 'missing')).statusCode, 404);
  assert.equal((await call('POST', { name: 'Board', url: 'https://board.example.org' })).statusCode, 404);
  assert.equal((await call('DELETE', undefined, 'annotateimg')).statusCode, 404);
  assert.equal(fs.existsSync(file), false);
});

test('ignores legacy and saved iframe entries without rewriting on read', async t => {
  const { call, file } = fixture(t);
  const url = 'https://board.example.org';
  const original = JSON.stringify({
    plugins: [null, { id: 'old', title: 'Old', kind: 'iframe', url },
      { id: 'board', name: 'Board', version: '1.0.0', apiVersion: 1, domains: ['PERSONAL'],
        capabilities: ['panels:alert'], panels: [{ id: 'board', type: 'iframe', url }] }],
    state: { old: { enabled: true }, board: { domains: ['WORK'] },
      annotateimg: { enabled: false, allowSiteStorage: true } },
  });
  fs.writeFileSync(file, original);
  assert.deepEqual((await call('GET')).json(), { plugins: [], state: { annotateimg: { enabled: false } } });
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal((await call('PATCH', { enabled: true }, 'board')).statusCode, 404);
  const expected = { plugins: [], state: { annotateimg: { enabled: false, domains: [] } } };
  assert.deepEqual((await call('PATCH', { domains: [] }, 'annotateimg')).json(), expected);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), expected);
});

test('unreadable configuration is never overwritten', async t => {
  const { call, file } = fixture(t);
  fs.writeFileSync(file, '{');
  assert.deepEqual((await call('GET')).json(), { plugins: [], state: {} });
  assert.equal((await call('PATCH', { enabled: true }, 'annotateimg')).statusCode, 500);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
