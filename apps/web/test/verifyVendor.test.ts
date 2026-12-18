import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scriptRel = 'scripts/verify-vendor.mjs';

function setupWorkspace(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-vendor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const rel of [scriptRel, 'packages/plugin-sdk/package.json', 'packages/plugin-sdk/src/index.ts']) {
    cpSync(join(repoRoot, rel), join(dir, rel), { recursive: true });
  }
  return dir;
}

function runVerifier(dir: string) {
  return spawnSync(process.execPath, [join(dir, scriptRel)], { encoding: 'utf8' });
}

test('verify-vendor succeeds gracefully when no vendor lockfiles exist', t => {
  const dir = setupWorkspace(t);
  const res = runVerifier(dir);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /No vendored plugins configured/);

  mkdirSync(join(dir, 'vendor'), { recursive: true });
  const resEmpty = runVerifier(dir);
  assert.equal(resEmpty.status, 0, resEmpty.stderr);
  assert.match(resEmpty.stdout, /No vendored plugins configured/);
});

test('verify-vendor fails when an unverified subdirectory exists without a matching lockfile', t => {
  const dir = setupWorkspace(t);
  mkdirSync(join(dir, 'vendor', 'rogue'), { recursive: true });
  const res = runVerifier(dir);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Unverified vendor directory without lockfile: vendor\/rogue/);
});

test('verify-vendor validates synthetic lockfile and rejects drift, hash mismatch, and SDK incompatibility', t => {
  const dir = setupWorkspace(t);
  const pluginDir = join(dir, 'vendor', 'demo', 'src');
  mkdirSync(pluginDir, { recursive: true });

  const entrySource = `export default { id: 'demo', version: '1.0.0', apiVersion: 1, };\n`;
  const entryPath = join(pluginDir, 'index.ts');
  writeFileSync(entryPath, entrySource);

  const digest = createHash('sha256').update(entrySource).digest('hex');
  const baseLock = {
    repository: 'https://example.test/demo.git',
    commit: 'a'.repeat(40),
    version: '1.0.0',
    apiVersion: 1,
    sdk: {
      version: '1.0.0',
      peer: '^1.0.0',
      sha256: 'b'.repeat(64),
    },
    files: {
      'src/index.ts': digest,
    },
  };

  const lockPath = join(dir, 'vendor', 'demo.lock.json');
  const writeLock = (patch: object) => writeFileSync(lockPath, JSON.stringify({ ...baseLock, ...patch }, null, 2));

  writeLock({});
  const ok = runVerifier(dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Vendor plugin demo 1\.0\.0 verified/);

  writeLock({ version: '0.0.1' });
  const badVersion = runVerifier(dir);
  assert.equal(badVersion.status, 1);
  assert.match(badVersion.stderr, /Manifest version/);

  writeLock({ apiVersion: 2 });
  const badApi = runVerifier(dir);
  assert.equal(badApi.status, 1);
  assert.match(badApi.stderr, /apiVersion/);

  writeLock({});
  writeFileSync(join(dir, 'packages/plugin-sdk/package.json'), '{"version":"2.0.0"}');
  const badSdk = runVerifier(dir);
  assert.equal(badSdk.status, 1);
  assert.match(badSdk.stderr, /Incompatible SDK/);

  cpSync(join(repoRoot, 'packages/plugin-sdk/package.json'), join(dir, 'packages/plugin-sdk/package.json'));
  appendFileSync(entryPath, '// tampered\n');
  const badHash = runVerifier(dir);
  assert.equal(badHash.status, 1);
  assert.match(badHash.stderr, /SHA-256 mismatch: src\/index\.ts/);
});
