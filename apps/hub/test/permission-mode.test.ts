import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isAutoModeArgv, providerToCliBinary } from '../src/herdr.js';
import { readClaudePermissionMode } from '../src/transcriptTailer.js';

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

test("a Claude lead's current mode comes from the last transcript record that has one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-mode-'));
  const file = path.join(dir, 't.jsonl');
  const lines = [
    { type: 'user', permissionMode: 'default' },
    { type: 'user', permissionMode: 'auto' },
    { type: 'assistant', message: { content: '"permissionMode":"plan"' } },
  ];
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  assert.equal(readClaudePermissionMode(file), 'auto');
  fs.rmSync(dir, { recursive: true });
});
