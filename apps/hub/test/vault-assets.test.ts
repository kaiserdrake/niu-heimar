import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { CouchVaultSync } from '../src/couchdb.js';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { setup } from './vaultHelpers.js';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

function env(t: TestContext) {
  const e = setup();
  const { vault, db } = e;
  const app = Fastify({ bodyLimit: 64 * 1024 * 1024 });
  registerVaultRoutes(app, { vault, db, couch: new CouchVaultSync(db, vault, { url: '' }), sessionInfo: () => undefined });
  t.after(async () => {
    await app.close();
    e.cleanup();
  });
  const note = vault.create({ title: 'x', folder: 'Notes', domain: 'PERSONAL', isProposal: true });
  const upload = (bytes = png, domain = 'PERSONAL', noteId = note.id) => app.inject({
    method: 'POST', url: '/api/vault/assets',
    payload: { domain, noteId, name: 'photo.png', dataBase64: bytes.toString('base64') },
  });
  return { ...e, note, upload, get: (url: string) => app.inject({ method: 'GET', url }) };
}

test('asset type and headers follow bytes, not the extension', async (t) => {
  const e = env(t);
  for (const [bytes, ext, type] of [
    [png, 'png', 'png'], [Buffer.from('ffd8ff', 'hex'), 'jpg', 'jpeg'],
    [Buffer.from('GIF89a'), 'gif', 'gif'], [Buffer.from('RIFF1234WEBP'), 'webp', 'webp'],
  ] as const) {
    const res = await e.upload(bytes);
    assert.equal(res.statusCode, 200);
    const { file, url, markdown } = res.json();
    assert.match(file, new RegExp('^[a-f0-9]{16}[.]' + ext + '$'));
    assert.equal(markdown, `![photo](../Assets/${file})`);
    const read = await e.get(url);
    assert.deepEqual(read.rawPayload, bytes);
    assert.equal(read.headers['content-type'], 'image/' + type);
    assert.equal(read.headers['content-security-policy'], 'sandbox');
    assert.equal(read.headers['x-content-type-options'], 'nosniff');
    assert.equal(read.headers['cache-control'], 'private, max-age=31536000, immutable');
  }
  for (const text of ['<svg/>', '<html>', 'RIFF1234WAVE']) {
    assert.equal((await e.upload(Buffer.from(text))).statusCode, 415);
  }
  assert.equal((await e.upload(Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]))).statusCode, 413);
});

test('dedup, reserved Assets, moves, archive and domain confinement', async (t) => {
  const { note, vault, vaultDir, upload, get } = env(t);
  assert.throws(() => vault.createFolder('PERSONAL', 'Assets'));
  const { file, url } = (await upload()).json();
  assert.equal((await upload()).json().file, file);
  assert.deepEqual(fs.readdirSync(path.join(vaultDir, 'PERSONAL/Assets')), [file]);
  assert.ok(!vault.tree('PERSONAL').folders.includes('Assets'));
  assert.throws(() => vault.renameFolder('PERSONAL', 'Assets', 'Other'));
  vault.createFolder('PERSONAL', 'Foo');
  assert.throws(() => vault.renameFolder('PERSONAL', 'Foo', 'Assets'));
  assert.throws(() => vault.moveNote(note.id, 'Assets/sub'));
  vault.moveNote(note.id, 'Foo/sub');
  assert.equal((await get(url)).statusCode, 200);
  assert.equal((await upload()).json().markdown, `![photo](../../Assets/${file})`);
  vault.renameFolder('PERSONAL', 'Foo', 'Bar');
  assert.equal((await get(url)).statusCode, 200);
  assert.equal((await upload(png, 'WORK')).statusCode, 403);
  assert.equal((await upload(png, 'PERSONAL', 'missing')).statusCode, 404);
  assert.equal((await get(url.replace('PERSONAL', 'WORK'))).statusCode, 404);
  const work = vault.create({ title: 'work', domain: 'WORK', folder: 'Notes', isProposal: false });
  assert.equal((await upload(png, 'PERSONAL', work.id)).statusCode, 403);
  assert.equal((await upload(png, 'WORK', work.id)).statusCode, 200);
  vault.archive(note.id);
  assert.equal((await upload()).statusCode, 409);
  assert.deepEqual((await get(url)).rawPayload, png);
});

test('reject traversal, symlinked file and symlinked Assets on read and write', async (t) => {
  const { upload, get, vaultDir } = env(t);
  const { file, url } = (await upload()).json();
  for (const invalid of ['../' + file, '..%2F' + file, file + '.svg', file.toUpperCase(), '1.png']) {
    assert.ok((await get('/api/vault/assets/PERSONAL/' + invalid)).statusCode >= 400);
  }
  const dir = path.join(vaultDir, 'PERSONAL/Assets');
  const target = path.join(dir, file);
  const work = path.join(vaultDir, 'WORK/Assets');
  fs.mkdirSync(work, { recursive: true });
  fs.renameSync(target, path.join(work, file));
  fs.symlinkSync(path.join(work, file), target);
  assert.equal((await get(url)).statusCode, 403);
  assert.equal((await upload()).statusCode, 403);
  fs.renameSync(dir, dir + '-old');
  fs.symlinkSync(work, dir);
  assert.equal((await get(url)).statusCode, 403);
  assert.equal((await upload(Buffer.from('GIF87a'))).statusCode, 403);
  assert.deepEqual(fs.readdirSync(work), [file]);
});
