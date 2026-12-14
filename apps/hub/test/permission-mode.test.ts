import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAutoModeArgv, providerToCliBinary } from '../src/herdr.js';

test('codex Auto stays sandboxed, with the given folders writable', () => {
  const argv = providerToCliBinary('codex', 'default', { permissionMode: 'auto', addDirs: ['/vault/PERSONAL'] });
  assert.deepEqual(argv, ['codex', '--no-daemon', '--approve-for-me', '--add-dir', '/vault/PERSONAL']);
});

test('codex Ask gets no approval flags', () => {
  const argv = providerToCliBinary('codex', 'default', { addDirs: ['/vault/PERSONAL'] });
  assert.deepEqual(argv, ['codex', '--no-daemon']);
});

test('Auto is recognised from a lead launch command of any provider', () => {
  for (const provider of ['claude', 'gemini-neon', 'codex', 'opencode'] as const) {
    assert.equal(isAutoModeArgv(providerToCliBinary(provider, 'default', { permissionMode: 'auto' })), true);
    assert.equal(isAutoModeArgv(providerToCliBinary(provider, 'default', {})), false);
  }
});
