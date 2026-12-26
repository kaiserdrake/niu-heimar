import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { editableSettings, saveVaultSyncConfig, VAULT_SYNC_DEFAULTS } from '../src/vault/gitSync.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-sync-settings-'));
const vault = path.join(root, '.vault');
const file = path.join(root, 'vault-sync.json');
const { gitDir: _gitDir, ...valid } = { ...VAULT_SYNC_DEFAULTS, enabled: true, remote: 'git@github.com:owner/repo.git' };

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('saving keeps gitDir, ignores a submitted one and writes a private file', () => {
  fs.writeFileSync(file, JSON.stringify({ gitDir: '/srv/kept.git' }));
  const saved = saveVaultSyncConfig(file, { ...valid, gitDir: '/tmp/other' }, vault);
  assert.equal(saved.gitDir, '/srv/kept.git');
  assert.equal(saved.remote, valid.remote);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('unsafe values are refused and leave the file as it was', () => {
  const before = fs.readFileSync(file, 'utf8');
  for (const bad of [
    { remote: 'https://token@github.com/owner/repo.git' },
    { remote: 'git@localhost:repo.git' },
    { remote: '' },
    { branch: '--upload-pack=x' },
    { branch: 'a..b' },
    { keyFile: path.join(vault, 'key') },
    { keyFile: '/tmp/a key' },
    { keyFile: '~/.ssh/id_ed25519' },
    { knownHostsFile: '~/.ssh/known_hosts' },
    { remoteCheckSeconds: 1 },
    { enabled: 'yes' },
  ]) {
    assert.throws(() => saveVaultSyncConfig(file, { ...valid, ...bad }, vault), /vault-sync/, JSON.stringify(bad));
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('a rejected remote is never sent back', () => {
  const settings = editableSettings({ ...VAULT_SYNC_DEFAULTS, remote: 'https://token@github.com/a/b.git' });
  assert.equal(settings.remote, '');
});
