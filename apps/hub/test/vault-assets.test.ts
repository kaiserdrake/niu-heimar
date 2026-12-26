import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import { registerVaultRoutes } from '../src/vault/routes.js';
import { archiveOnDisk, setup } from './vaultHelpers.js';

const png = Buffer.from('89504e470d0a1a0a', 'hex');

function env(t: TestContext) {
  const e = setup();
  const { vault, db } = e;
  const app = Fastify({ bodyLimit: 64 * 1024 * 1024 });
  registerVaultRoutes(app, { vault, db, sessionInfo: () => undefined });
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
    assert.equal(file, 'photo.' + ext);
    assert.equal(markdown, `![[${file}]]`);
    const read = await e.get(url);
    assert.deepEqual(read.rawPayload, bytes);
    assert.equal(read.headers['content-type'], 'image/' + type);
    assert.equal(read.headers['content-security-policy'], 'sandbox');
    assert.equal(read.headers['x-content-type-options'], 'nosniff');
    assert.equal(read.headers['cache-control'], 'private, no-store');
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
  assert.deepEqual(fs.readdirSync(path.join(vaultDir, 'PERSONAL/Notes/Assets')), [file]);
  assert.ok(!vault.tree('PERSONAL').folders.includes('Notes/Assets'));
  assert.throws(() => vault.renameFolder('PERSONAL', 'Assets', 'Other'));
  vault.createFolder('PERSONAL', 'Foo');
  assert.throws(() => vault.renameFolder('PERSONAL', 'Foo', 'Assets'));
  assert.throws(() => vault.moveNote(note.id, 'Assets/sub'));
  vault.moveNote(note.id, 'Foo/sub');
  assert.equal((await get(url)).statusCode, 200);
  assert.equal((await upload()).json().markdown, `![[photo 2.png]]`);
  vault.renameFolder('PERSONAL', 'Foo', 'Bar');
  assert.equal((await get(url)).statusCode, 200);
  assert.equal((await upload(png, 'WORK')).statusCode, 403);
  assert.equal((await upload(png, 'PERSONAL', 'missing')).statusCode, 404);
  assert.equal((await get(url.replace('PERSONAL', 'WORK'))).statusCode, 404);
  const work = vault.create({ title: 'work', domain: 'WORK', folder: 'Notes', isProposal: false });
  assert.equal((await upload(png, 'PERSONAL', work.id)).statusCode, 403);
  assert.equal((await upload(png, 'WORK', work.id)).statusCode, 200);
  archiveOnDisk({ vault, vaultDir }, note.id);
  assert.equal((await upload()).statusCode, 409);
  assert.deepEqual((await get(url)).rawPayload, png);
});

test('reject traversal, symlinked file and symlinked Assets on read and write', async (t) => {
  const { upload, get, vaultDir } = env(t);
  const { file, url } = (await upload()).json();
  for (const invalid of ['../' + file, '..%2F' + file, file + '.svg', file.toUpperCase(), '1.png']) {
    assert.ok((await get('/api/vault/assets/PERSONAL/' + invalid)).statusCode >= 400);
  }
  const dir = path.join(vaultDir, 'PERSONAL/Notes/Assets');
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

const jpeg = fs.readFileSync(new URL('./fixtures/image.jpg', import.meta.url));

test('phone JPEG file drop at vault root resolves before and after archive, PERSONAL only', async t => {
  const e = env(t);
  fs.writeFileSync(path.join(e.vaultDir, 'image.jpg'), jpeg);
  e.vault.save(e.note.id, e.note.version, '![[image.jpg]]');
  const url = '/api/vault/assets/PERSONAL/image.jpg';
  const photo = await e.get(url + '?folder=Notes');
  assert.equal(photo.headers['content-type'], 'image/jpeg');
  assert.deepEqual(photo.rawPayload, jpeg);
  for (const domain of ['WORK', 'EXTRAS']) {
    assert.equal((await e.get(url.replace('PERSONAL', domain))).statusCode, 404);
  }
  archiveOnDisk(e, e.note.id);
  assert.match(e.vault.detail(e.note.id).markdown, /!\[\[image.jpg\]\]/);
  assert.deepEqual((await e.get(url + '?folder=Archive%2FNotes')).rawPayload, jpeg);
  assert.ok(e.has('image.jpg'));
});

test('named attachments resolve by folder or unique name, never via hidden or foreign folders', async t => {
  const e = env(t);
  const url = '/api/vault/assets/PERSONAL/Pasted%20image.JPEG';
  for (const dir of ['WORK/Notes', 'PERSONAL/.trash', 'PERSONAL/.niu']) {
    e.put(dir + '/Pasted image.JPEG', 'private');
  }
  assert.equal((await e.get(url)).statusCode, 404);
  e.put('PERSONAL/Other/Pasted image.JPEG', '');
  fs.writeFileSync(path.join(e.vaultDir, 'PERSONAL/Other/Pasted image.JPEG'), jpeg);
  assert.deepEqual((await e.get(url)).rawPayload, jpeg);
  e.put('PERSONAL/Notes/Assets/Pasted image.JPEG', '');
  fs.writeFileSync(path.join(e.vaultDir, 'PERSONAL/Notes/Assets/Pasted image.JPEG'), jpeg);
  assert.equal((await e.get(url)).statusCode, 409);
  assert.deepEqual((await e.get(url + '?folder=Archive%2FNotes')).rawPayload, jpeg);
  assert.deepEqual((await e.get(url + '?source=Other%2FPasted%20image.JPEG')).rawPayload, jpeg);
  e.put('PERSONAL/Notes/Assets/photo.heic', 'download');
  assert.equal((await e.get('/api/vault/assets/PERSONAL/photo.heic')).headers['content-type'], 'application/octet-stream');
});
