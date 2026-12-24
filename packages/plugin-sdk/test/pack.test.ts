import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { checkPluginDirectory, packPlugin } from '../src/v2/pack.js';

const manifest = readFileSync(new URL('../sample/public/manifest.json', import.meta.url), 'utf8');

function entries(archive: Buffer) {
  const tar = gunzipSync(archive);
  const found: Record<string, string> = {};
  for (let at = 0; tar[at];) {
    const field = (from: number, to: number) => tar.toString('utf8', at + from, at + to).replace(/\0.*$/s, '');
    const size = parseInt(field(124, 136), 8);
    const prefix = field(345, 500);
    found[(prefix ? prefix + '/' : '') + field(0, 100)] = tar.toString('utf8', at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

test('pack writes the package layout and refuses unsafe folders', async t => {
  const root = mkdtempSync(join(tmpdir(), '9hub-pack-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'dist');
  const long = 'assets/' + 'a'.repeat(60) + '/' + 'b'.repeat(60) + '.js';
  mkdirSync(join(dir, 'assets', 'a'.repeat(60)), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), manifest);
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  writeFileSync(join(dir, long), 'x'.repeat(700));

  const result = await packPlugin(dir, { outDir: join(root, 'out') });
  assert.equal(result.file, join(root, 'out', 'tally-1.0.0.tgz'));
  const files = entries(readFileSync(result.file));
  assert.deepEqual(Object.keys(files), [long, 'index.html', 'manifest.json']);
  assert.equal(files[long], 'x'.repeat(700));
  assert.equal((await packPlugin(dir, { outDir: join(root, 'again') })).sha256, result.sha256);

  await assert.rejects(packPlugin(dir, { outDir: dir }), /outside/);
  await assert.rejects(packPlugin(dir, { outDir: join(dir, 'out') }), /outside/);
  symlinkSync('/etc/hostname', join(dir, 'link'));
  await assert.rejects(checkPluginDirectory(dir), /Links/);
  rmSync(join(dir, 'link'));
  rmSync(join(dir, 'index.html'));
  await assert.rejects(checkPluginDirectory(dir), /entry page/);
  writeFileSync(join(dir, 'manifest.json'), '{}');
  await assert.rejects(checkPluginDirectory(dir), /Invalid manifest/);
});
