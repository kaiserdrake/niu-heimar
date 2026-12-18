import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCommandGuard, checkFilePathGuard, redactSecrets } from '../src/guard.js';
import type { ProjectConfig } from '../src/types.js';

const PERSONAL_PROJECT: ProjectConfig = {
  id: 'niu-heimar',
  name: 'niu-heimar',
  path: '/tmp/niu-heimar',
  machineId: 'local',
  host: 'localhost',
  type: 'local',
  domain: 'PERSONAL',
  vcs: 'git',
  allowPersonalMcps: true,
};

test('redactSecrets redacts AIza, sk-, and Bearer tokens while keeping surrounding text', () => {
  const googleKey = 'AIzaSyD1234567890abcdefghijklmnopqrstuv';
  const openAiKey = 'sk-proj-1234567890abcdefghijklmnop';
  const anthropicKey = 'sk-ant-api03-1234567890abcdefghijklmnop';
  const bearerToken = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload';

  const input = `Upstream error: key=${googleKey} openai=${openAiKey} claude=${anthropicKey} auth="${bearerToken}"`;
  const redacted = redactSecrets(input);

  assert.equal(redacted.includes(googleKey), false);
  assert.equal(redacted.includes(openAiKey), false);
  assert.equal(redacted.includes(anthropicKey), false);
  assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), false);
  assert.match(redacted, /\[REDACTED\]/);
  assert.match(redacted, /^Upstream error:/);
});

test('checkFilePathGuard blocks provider-secrets.json', () => {
  const rootFile = checkFilePathGuard('provider-secrets.json');
  assert.equal(rootFile.allowed, false);
  assert.match(rootFile.reason || '', /secret store guard/i);

  const nestedFile = checkFilePathGuard('state/provider-secrets.json');
  assert.equal(nestedFile.allowed, false);
  assert.match(nestedFile.reason || '', /secret store guard/i);

  const allowedFile = checkFilePathGuard('apps/hub/src/research.ts');
  assert.equal(allowedFile.allowed, true);
});

test('checkCommandGuard blocks shell commands referencing provider-secrets.json', () => {
  const blocked = checkCommandGuard('cat ~/.local/state/niu-heimar-ide/provider-secrets.json', PERSONAL_PROJECT);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason || '', /provider-secrets\.json/);
});
