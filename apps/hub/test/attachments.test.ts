import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import { AttachmentStore, registerAttachmentDelete } from '../src/attachments.js';

const scope = JSON.stringify(['PERSONAL', 'sess-a']);
const other = JSON.stringify(['PERSONAL', 'sess-b']);
const input = { name: 'annotation.png', dataBase64: 'YQ==' };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-attachments-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new AttachmentStore(dir);
}

test('a missing or foreign attachment rejects the whole message before staging', async t => {
  const store = fixture(t);
  const valid = store.saveBase64File(input, scope);
  const missing = store.saveBase64File(input, scope);
  fs.unlinkSync(missing.path);
  for (const bad of [missing, store.saveBase64File(input, other)]) {
    const result = await store.prepareForSend([valid, bad], scope, false, async () => assert.fail());
    assert.equal(result.status, 404);
    assert.match(result.error!, /annotation.png.*not found.*another session/);
  }
});

test('SSH requires a staged path, local agents can fall back to the upload', async t => {
  const store = fixture(t);
  const file = store.saveBase64File(input);
  for (const response of [{ ok: false }, { ok: true, path: file.path }]) {
    const result = await store.prepareForSend([file], scope, true, async () => response);
    assert.equal(result.status, 502);
    assert.match(result.error!, /hc put.*annotation.png.*SSH/);
  }
  const local = await store.prepareForSend([file], scope, false, async () => ({ ok: false }));
  assert.equal(local.attached?.[0].path, file.path);
  const remote = await store.prepareForSend([file], scope, true, async () => ({ ok: true, path: '/remote/file' }));
  assert.equal(remote.attached?.[0].path, '/remote/file');
});

test('session cleanup removes owned directories and records, preserving unowned and foreign files', t => {
  const store = fixture(t);
  const owned = store.saveBase64File(input, scope);
  const foreign = store.saveBase64File(input, other);
  const unowned = store.saveBase64File(input);
  assert.throws(() => store.saveBase64File({ ...input, name: '.trace-owner' }), /Reserved/);
  const outside = path.join(store.rootDir, '..', 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, '.trace-owner'), scope);
  fs.symlinkSync(outside, path.join(store.rootDir, 'att-bad'));
  fs.symlinkSync(outside, path.join(path.dirname(owned.path), 'link'));
  store.deleteSessionAttachments('sess-a');
  assert.equal(fs.existsSync(path.dirname(owned.path)), false);
  assert.equal(fs.readFileSync(path.join(outside, '.trace-owner'), 'utf8'), scope);
  assert.ok(store.resolveFile(foreign.id, foreign.name, other));
  assert.ok(store.resolveFile(unowned.id, unowned.name, scope));
});


test('DELETE requires exact ownership, removes file and record and cannot follow an escape', async t => {
  const store = fixture(t);
  const app = Fastify();
  t.after(() => app.close());
  registerAttachmentDelete(app, store, id => id === 'sess-b' ? other : id === 'sess-a' ? scope : undefined);
  const remove = async (id: string, sessionId = 'sess-a') => (await app.inject({
    method: 'DELETE', url: '/api/attachments/' + encodeURIComponent(id), payload: { sessionId },
  })).statusCode;
  const owned = store.saveBase64File(input, scope);
  assert.equal(await remove(owned.id, 'sess-b'), 404);
  assert.equal(await remove(owned.id, 'unknown'), 404);
  assert.equal(await remove(store.saveBase64File(input).id), 404);
  assert.equal(await remove(store.saveBase64File(input, '["WORK","sess-a"]').id), 404);
  assert.ok(fs.existsSync(owned.path));
  assert.equal(await remove(owned.id), 200);
  assert.ok(!fs.existsSync(path.dirname(owned.path)));
  assert.equal(await remove(owned.id), 404);
  const outside = path.resolve(store.rootDir, '../att-abc');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, '.trace-owner'), scope);
  fs.symlinkSync(outside, path.join(store.rootDir, 'att-bad'));
  assert.equal(await remove('att-bad'), 404);
  assert.equal(await remove('../att-abc'), 404);
  assert.ok(fs.existsSync(path.join(outside, '.trace-owner')));
});
