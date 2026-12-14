import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { AttachmentStore } from '../src/attachments.js';
import { registerTraceImages, TraceImages } from '../src/traceImages.js';
import { readRichAgentTranscript } from '../src/transcriptTailer.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-'));
const root = path.join(tmp, 'WORK');
const other = root + '-other';
const vault = path.join(tmp, 'vault', 'WORK');
const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const png = Buffer.from(data, 'base64');
const store = new AttachmentStore(tmp);
const cache = new TraceImages();
const app = Fastify();
app.addHook('onRequest', async (req, reply) => {
  if (!req.headers.authorization) return reply.code(401).send();
});
registerTraceImages(app, cache, store.rootDir, id => id === 'missing' ? undefined : {
  scope: id, root: id === 'work' ? root : other, vaultDirs: id === 'work' ? [vault] : [],
});
after(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true });
});
const get = (src: string, id = 'work') => app.inject({
  url: '/api/sessions/' + id + '/trace-image', query: { src }, headers: { authorization: 'test' },
});

test('session route inherits API hooks, checks real files and rejects sibling, symlink and content escapes', async () => {
  for (const dir of [root, other]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'pic.png'), png);
  }
  fs.symlinkSync(other, path.join(root, 'outside'));
  fs.symlinkSync(path.join(other, 'pic.png'), path.join(root, 'link.png'));
  fs.symlinkSync('pic.png', path.join(root, 'inside.png'));
  fs.writeFileSync(path.join(root, 'html.png'), '<html><script></script>');
  fs.writeFileSync(path.join(root, 'svg.png'), '<svg onload="alert(1)"/>');
  assert.equal((await app.inject('/api/sessions/work/trace-image?src=pic.png')).statusCode, 401);
  for (const src of ['../WORK-other/pic.png', path.join(other, 'pic.png'), 'outside/pic.png', 'link.png',
    'svg.png', 'html.png', 'missing.png', '.', 'https://example.org/abc.png']) {
    assert.equal((await get(src)).statusCode, 404, src);
  }
  for (const src of ['inside.png', 'pic.png', path.join(root, 'pic.png')]) {
    const res = await get(src);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.rawPayload, png);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(String(res.headers['content-security-policy']), /sandbox/);
  }
});

test('only the session domain vault is allowed and its symlinks stay confined', async () => {
  const personal = path.join(tmp, 'vault', 'PERSONAL');
  for (const dir of [vault, personal]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pic.png'), png);
  }
  fs.symlinkSync(personal, path.join(vault, 'other'));
  assert.equal((await get(path.join(vault, 'pic.png'))).statusCode, 200);
  assert.equal((await get(path.join(personal, 'pic.png'))).statusCode, 404);
  assert.equal((await get(path.join(vault, 'other', 'pic.png'))).statusCode, 404);
  assert.equal((await get(path.join(vault, 'pic.png'), 'personal')).statusCode, 404);
});

test('uploads require session ownership even through absolute paths', async () => {
  const att = store.saveBase64File({ name: 'x.png', dataBase64: data }, 'work');
  for (const src of [att.path, 'upload:' + att.id + '/x.png']) {
    assert.equal((await get(src)).statusCode, 200);
    assert.equal((await get(src, 'personal')).statusCode, 404);
  }
  const link = path.join(path.dirname(att.path), 'link.png');
  fs.symlinkSync(path.join(other, 'pic.png'), link);
  assert.equal((await get(link)).statusCode, 404);
});

test('prompt, response and tool images stay scoped and out of JSON', async () => {
  const image = { type: 'image', source: { type: 'base64', data } };
  const part = { inlineData: { data, mimeType: 'image/png' } };
  const samples = {
    claude: [
      { type: 'user', message: { content: [image] } },
      { type: 'assistant', message: { content: [image, { type: 'tool_use', name: 'Read', id: 'a' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: [image] }] } },
    ],
    'gemini-neon': [
      { type: 'USER_INPUT', content: [part] },
      { type: 'PLANNER_RESPONSE', content: [part], tool_calls: [{ name: 'Read' }] },
      { type: 'GENERIC', content: [part] },
    ],
  };
  for (const provider of ['claude', 'gemini-neon'] as const) {
    const file = path.join(tmp, provider + '.jsonl');
    fs.writeFileSync(file, samples[provider].map(row => JSON.stringify(row)).join('\n'));
    const { blocks } = readRichAgentTranscript(provider, file, 24, b => cache.store('work', b));
    assert.ok(!JSON.stringify(blocks).includes(data));
    const ref = blocks[0].text?.match(/embedded:[a-f0-9]{64}/)?.[0];
    assert.ok(ref);
    assert.equal(blocks[1].text?.split(ref).length, 3);
    assert.deepEqual((await get(ref)).rawPayload, png);
    assert.equal((await get(ref, 'personal')).statusCode, 404);
  }
});

test('Markdown data images in assistant and tool text become short references', () => {
  const file = path.join(tmp, 'inline.jsonl');
  const text = '![screen](data:image/png;base64,' + data + ')';
  const rows = [
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: text }] } },
  ];
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
  const { blocks } = readRichAgentTranscript('claude', file, 24, b => cache.store('work', b));
  assert.equal(blocks[0].text?.match(/embedded:/g)?.length, 2);
  assert.ok(!JSON.stringify(blocks).includes(data));
});
