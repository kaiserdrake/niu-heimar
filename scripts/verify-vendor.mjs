import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');

// This pin uses a stable, nonzero-major caret range. Fail closed on other syntax.
function compatible(version, peer) {
  const stable = /^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  if (!peer.startsWith('^') || !stable.test(peer.slice(1)) || !stable.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  const [required, minMinor, minPatch] = peer.slice(1).split('.').map(Number);
  return major === required && (minor > minMinor || minor === minMinor && patch >= minPatch);
}

function verifyLockfile(lockFileName, supported, sdkVersion) {
  const name = lockFileName.slice(0, -'.lock.json'.length);
  const lock = JSON.parse(read(`vendor/${lockFileName}`));
  assert.match(lock.commit, /^[a-f0-9]{40}$/, `${name}: Invalid source revision`);
  assert.match(lock.sdk.sha256, /^[a-f0-9]{64}$/, `${name}: Invalid upstream SDK archive digest`);
  const directory = join(root, 'vendor', name);
  const remaining = new Set(Object.keys(lock.files));
  function visit(relative) {
    const path = join(directory, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) visit(relative ? `${relative}/${entry}` : entry);
      return;
    }
    assert(stat.isFile() && remaining.delete(relative), `${name}: Unexpected entry: ${relative}`);
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
    assert.equal(digest, lock.files[relative], `${name}: SHA-256 mismatch: ${relative}`);
  }
  visit('');
  assert(!remaining.size, `${name}: Missing files: ${[...remaining].join(', ')}`);

  // Read literal declarations without executing either package.
  const manifest = read(`vendor/${name}/src/index.ts`);
  const version = manifest.match(/\bversion:\s*['"]([^'"]+)['"]/)?.[1];
  const api = Number(manifest.match(/\bapiVersion:\s*(\d+)\s*,/)?.[1]);
  assert(version && version === lock.version, `${name}: Manifest version differs from lock`);
  assert(api === 1 && api === lock.apiVersion && api === supported, `${name}: Unsupported or mismatched apiVersion`);
  for (const value of [lock.sdk.version, sdkVersion]) {
    assert(compatible(value, lock.sdk.peer), `${name}: Incompatible SDK ${value} for ${lock.sdk.peer}`);
  }
  console.log(`Vendor plugin ${name} ${version} verified at ${lock.commit}`);
}

function verify() {
  const vendorDir = join(root, 'vendor');
  if (!existsSync(vendorDir)) {
    console.log('No vendored plugins configured — skipping.');
    return;
  }
  const entries = readdirSync(vendorDir).sort();
  const lockfiles = entries.filter(f => f.endsWith('.lock.json'));
  const lockNames = new Set(lockfiles.map(f => f.slice(0, -'.lock.json'.length)));
  for (const entry of entries) {
    if (entry.endsWith('.lock.json')) continue;
    if (lstatSync(join(vendorDir, entry)).isDirectory()) {
      assert(lockNames.has(entry), `Unverified vendor directory without lockfile: vendor/${entry}`);
    }
  }
  if (lockfiles.length === 0) {
    console.log('No vendored plugins configured — skipping.');
    return;
  }
  const supported = Number(read('packages/plugin-sdk/src/index.ts').match(/export const API_VERSION\s*=\s*(\d+);/)?.[1]);
  const sdk = JSON.parse(read('packages/plugin-sdk/package.json'));
  for (const lockFileName of lockfiles) {
    verifyLockfile(lockFileName, supported, sdk.version);
  }
}

try {
  verify();
} catch (error) {
  console.error('Vendor verification failed: ' + error.message);
  process.exitCode = 1;
}
