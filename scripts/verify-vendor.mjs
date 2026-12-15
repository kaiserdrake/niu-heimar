import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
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

function verify() {
  const lock = JSON.parse(read('vendor/annotateimg.lock.json'));
  assert.match(lock.commit, /^[a-f0-9]{40}$/, 'Invalid source revision');
  assert.match(lock.sdk.sha256, /^[a-f0-9]{64}$/, 'Invalid upstream SDK archive digest');
  const directory = join(root, 'vendor/annotateimg');
  const remaining = new Set(Object.keys(lock.files));
  function visit(relative) {
    const path = join(directory, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) visit(relative ? relative + '/' + name : name);
      return;
    }
    assert(stat.isFile() && remaining.delete(relative), 'Unexpected entry: ' + relative);
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
    assert.equal(digest, lock.files[relative], 'SHA-256 mismatch: ' + relative);
  }
  visit('');
  assert(!remaining.size, 'Missing files: ' + [...remaining].join(', '));

  // Read literal declarations without executing either package.
  const manifest = read('vendor/annotateimg/src/index.ts');
  const version = manifest.match(/\bversion:\s*['"]([^'"]+)['"]/)?.[1];
  const api = Number(manifest.match(/\bapiVersion:\s*(\d+)\s*,/)?.[1]);
  const supported = Number(read('packages/plugin-sdk/src/index.ts').match(/export const API_VERSION\s*=\s*(\d+);/)?.[1]);
  assert(version && version === lock.version, 'Manifest version differs from lock');
  assert(api === 1 && api === lock.apiVersion && api === supported, 'Unsupported or mismatched apiVersion');
  const sdk = JSON.parse(read('packages/plugin-sdk/package.json'));
  for (const value of [lock.sdk.version, sdk.version]) {
    assert(compatible(value, lock.sdk.peer), 'Incompatible SDK ' + value + ' for ' + lock.sdk.peer);
  }
  console.log('AnnotateImg ' + version + ' verified at ' + lock.commit);
}

try { verify(); } catch (error) {
  console.error('AnnotateImg verification failed: ' + error.message);
  process.exitCode = 1;
}
