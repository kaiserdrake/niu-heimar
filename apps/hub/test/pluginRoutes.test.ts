import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { BUILTIN_PLUGIN_IDS, registerPluginRoutes } from '../src/pluginRoutes.js';

const form = { name: 'Team Board', url: 'https://board.example.org' };
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-test-'));
  const file = path.join(dir, 'plugins.json');
  const app = Fastify();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true }); });
  fs.writeFileSync(path.join(dir, 'plugins.example.json'), '{"plugins":[]}');
  registerPluginRoutes(app, dir);
  const call = (method: 'POST'|'GET'|'PATCH'|'DELETE', payload?: object, id = '') =>
    app.inject({ method, url: '/api/plugins' + (id ? '/' + id : ''), payload, headers: { host: 'hub.test:8443', origin: 'https://ui.test' } });
  return { call, file };
}

test('URL manifests, WORK opt-in, persisted overrides and deletion', async t => {
  const { call, file } = fixture(t);
  assert.deepEqual((await call('GET')).json(), { plugins: [], state: {} });
  const first = (await call('POST', { ...form, domains: ['PERSONAL', 'WORK'] })).json();
  assert.deepEqual(first.plugins, [{ name: form.name, id: 'team-board', version: '1.0.0', apiVersion: 1,
    domains: ['PERSONAL'], capabilities: ['panels:alert'], panels: [{ type: 'iframe', id: 'team-board', url: form.url + '/' }] }]);
  assert.equal(first.state['team-board'].allowSiteStorage, false);
  const second = (await call('POST', { ...form, domains: ['WORK'], allowedInWork: true, allowSiteStorage: true })).json();
  assert.equal(second.plugins[1].id, 'team-board-2');
  assert.deepEqual(second.plugins[1].domains, ['WORK']);
  assert.equal(second.state['team-board-2'].allowSiteStorage, true);
  const patch = async (payload: object) => (await call('PATCH', payload, 'team-board')).json().state['team-board'];
  assert.deepEqual((await patch({ domains: ['WORK'] })).domains, []);
  assert.deepEqual((await patch({ allowedInWork: true })).domains, ['WORK']);
  assert.deepEqual((await patch({ allowedInWork: false })).domains, []);
  assert.equal((await patch({ allowSiteStorage: true })).allowSiteStorage, true);
  assert.deepEqual(BUILTIN_PLUGIN_IDS, ['annotateimg']);
  assert.equal((await call('PATCH', { enabled: false, domains: ['WORK'] }, 'annotateimg')).statusCode, 200);
  assert.equal((await call('DELETE', undefined, 'annotateimg')).statusCode, 404);
  assert.equal((await call('DELETE', undefined, 'team-board')).statusCode, 200);
  const data = (await call('GET')).json();
  assert.deepEqual(data, JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(data.plugins.length, 1);
  assert.equal(data.state['team-board'], undefined);
  assert.deepEqual(data.state.annotateimg, { enabled: false, domains: ['WORK'] });
  assert.equal((await call('PATCH', { enabled: false }, 'missing')).statusCode, 404);
});

test('reject invalid URLs, fields, collisions, flags and domains', async t => {
  const { call } = fixture(t);
  for (const url of ['javascript:alert(1)', 'file:///x', 'ftp://x', 'https://', '/relative',
    'https://user:pass@foo.test', 'http://hub.test:1000', 'https://HUB.test.:8443', 'https://ui.test']) {
    assert.equal((await call('POST', { ...form, url })).statusCode, 400, url);
  }
  for (const bad of [{ name: ' ' }, { name: 'a'.repeat(81) }, { name: 'AnnotateImg' }, { id: 'annotateimg' },
    { commands: [] }, { panels: [] }, { kind: 'react' }, { enabled: false }]) {
    assert.equal((await call('POST', { ...form, ...bad })).statusCode, 400);
  }
  for (const bad of [{ domains: 'WORK' }, { domains: ['OTHER'] }, { domains: ['WORK','WORK'] },
    { allowedInWork: 1 }, { allowSiteStorage: 'yes' }, { enabled: 'true' }, { code: 'x' }]) {
    assert.equal((await call('POST', { ...form, ...bad })).statusCode, 400);
    assert.equal((await call('PATCH', bad, 'annotateimg')).statusCode, 400);
  }
});

test('migrate legacy iframe safely, filter malformed entries, preserve incompatible versions', async t => {
  const { call, file } = fixture(t);
  const [p] = (await call('POST', form)).json().plugins;
  const legacy = { id: 'pl-1234', title: 'Old', kind: 'iframe', url: form.url, allowInWorkDomain: true };
  fs.writeFileSync(file, JSON.stringify({
    plugins: [null, legacy, legacy, { ...legacy, kind: 'react', id: 'bad' }, { ...p, id: 'annotateimg' },
      { ...p, commands: [] }, { ...p, capabilities: ['storage'] }, { ...p, panels: [null] },
      { ...p, id: 'same-host', panels: [{ ...p.panels[0], url: 'http://hub.test' }] }, { ...p, apiVersion: 2, domains: ['WORK'] }],
    state: { 'pl-1234': { allowedInWork: 'yes' }, 'team-board': { domains: ['WORK'] }, annotateimg: { enabled: false } },
  }));
  const result = (await call('GET')).json();
  assert.equal(result.plugins.length, 2);
  assert.equal(result.plugins[0].name, 'Old');
  assert.deepEqual(result.plugins[0].domains, ['PERSONAL','EXTRAS']);
  assert.equal(result.plugins[1].apiVersion, 2);
  assert.deepEqual(result.plugins[1].domains, []);
  assert.deepEqual(result.state['team-board'].domains, []);
  fs.writeFileSync(file, '{');
  assert.deepEqual((await call('GET')).json(), { plugins: [], state: {} });
  assert.equal((await call('POST', form)).statusCode, 500);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('a hostname-specific exclusion survives updates through another hub alias', async t => {
  const { call, file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ plugins: [
    { id: 'local', title: 'Local', kind: 'iframe', url: 'https://hub.test:9000/' },
  ] }));
  const response = await call('POST', form);
  assert.deepEqual(response.json().plugins.map((p: { id: string }) => p.id), ['team-board']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).plugins.length, 2);
});
