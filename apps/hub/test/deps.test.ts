import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareRelease, DependencyManager } from '../src/deps.js';

test('stable npm versions compare numerically and ambiguous output stays unknown', () => {
  assert.deepEqual(compareRelease('1.9.3', '1.10.0'), { updateAvailable: true, latestVersion: '1.10.0' });
  assert.equal(compareRelease('2.0.0', '1.10.0').updateAvailable, false);
  assert.equal(compareRelease('1.0.0', '1.0.0').updateAvailable, false);
  assert.equal(compareRelease('1.0.0-beta', '1.0.0').updateAvailable, null);
  assert.equal(compareRelease('1.0.0', 'invalid').updateAvailable, null);
});

test('only Updates probes packages, rechecks fresh policy and isolates failures', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'deps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = (name: string, body: string) =>
    writeFileSync(join(dir, name), '#!/bin/sh\n' + body, { mode: 0o755 });
  script('dpkg-query', 'echo "example: $2"');
  script('dpkg', 'test "$1 $2 $3 $4" = "--compare-versions 1:2-2 gt 1:2-1"');
  script('apt-cache', 'echo "Installed: 1:2-1\nCandidate: 1:2-1"');
  const manager = new DependencyManager(dir);
  const dep = {
    id: 'example', name: 'example', category: 'runtime', required: true,
    checkCmd: 'echo 2', install: { any: 'false' },
    updateCheck: { any: { apt: 'example', bin: 'bash' } },
  };
  manager.loadManifest = () => ({
    schemaVersion: 1, pathDirs: [dir],
    dependencies: [
      dep,
      { ...dep, id: 'foreign', updateCheck: { any: { apt: 'other', bin: 'bash' } } },
      { ...dep, id: 'disabled', updateCheck: { any: false } },
      { ...dep, id: 'missing', checkCmd: 'false' },
      { ...dep, id: 'unsupported', updateCheck: undefined },
    ],
  });
  assert.equal((await manager.checkAll()).dependencies[0].updateAvailable, null);
  const refresh = async () => (await manager.checkAll({ checkUpdates: true })).dependencies;
  const items = await refresh();
  assert.deepEqual(items.map(d => d.updateAvailable), [false, null, null, null, null]);
  assert.equal(items[2].canUpdate, false);
  assert.equal(items[3].canInstall, true);
  assert.equal(items[4].canUpdate, true);
  script('apt-cache', 'echo "Installed: 1:2-1\nCandidate: 1:2-2"');
  const [updated] = await refresh();
  assert.equal(updated.updateAvailable, true);
  assert.equal(updated.latestVersion, '1:2-2');
  script('apt-cache', 'exit 1');
  assert.equal((await refresh())[0].updateAvailable, null);
});
