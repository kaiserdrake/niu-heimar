import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  captureAndStripProviderEnvKeys,
  maskSecret,
  ProviderSecretStore,
} from '../src/providerSecrets.js';

test('ProviderSecretStore enforces 0o700 dir, 0o600 file, atomic writes, and CRUD', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-secrets-'));
  const stateDir = path.join(root, 'state');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new ProviderSecretStore(stateDir);
  assert.equal(store.getKey('gemini-api'), '');
  assert.equal(store.deleteKey('gemini-api'), false);

  store.setKey('gemini-api', '  AIzaSyD123456789012345678901234567890  ');

  assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(store.filePath).mode & 0o777, 0o600);
  assert.equal(store.getKey('gemini-api'), 'AIzaSyD123456789012345678901234567890');

  // Atomic write leaves no stray .tmp files behind
  const files = fs.readdirSync(stateDir);
  assert.deepEqual(files, ['provider-secrets.json']);

  assert.equal(store.deleteKey('gemini-api'), true);
  assert.equal(store.getKey('gemini-api'), '');
  assert.equal(store.deleteKey('gemini-api'), false);
});

test('ProviderSecretStore resolution precedence: store > env > none', (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-secrets-prec-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

  const envKeys = new Map<string, { key: string; envVar: string }>([
    ['gemini-api', { key: 'AIzaEnvFallbackKey12345678901234567890', envVar: 'GEMINI_API_KEY' }],
  ]);
  const store = new ProviderSecretStore(stateDir, envKeys);

  // 1. Env fallback when store has no entry
  assert.equal(store.getKey('gemini-api'), 'AIzaEnvFallbackKey12345678901234567890');
  const envMeta = store.getMetadata('gemini-api', { supported: true, required: true });
  assert.equal(envMeta.configured, true);
  assert.equal(envMeta.source, 'env');
  assert.equal(envMeta.envVar, 'GEMINI_API_KEY');
  assert.equal(envMeta.updatedAt, null);
  assert.equal(envMeta.masked, 'AIza••••7890');

  // 2. Store overrides env
  store.setKey('gemini-api', 'AIzaStoredSecretKey9876543210987654321');
  assert.equal(store.getKey('gemini-api'), 'AIzaStoredSecretKey9876543210987654321');
  const storeMeta = store.getMetadata('gemini-api', { supported: true, required: true });
  assert.equal(storeMeta.configured, true);
  assert.equal(storeMeta.source, 'store');
  assert.ok(typeof storeMeta.updatedAt === 'string' && storeMeta.updatedAt.length > 0);
  assert.equal(storeMeta.masked, 'AIza••••4321');

  // 3. Deleting store entry falls back to env
  assert.equal(store.deleteKey('gemini-api'), true);
  assert.equal(store.getKey('gemini-api'), 'AIzaEnvFallbackKey12345678901234567890');
  assert.equal(store.getMetadata('gemini-api', { supported: true, required: true }).source, 'env');

  // 4. Unset provider reports source: 'none'
  const noneMeta = store.getMetadata('ollama', { supported: true, required: false, envVar: 'OLLAMA_API_KEY' });
  assert.deepEqual(noneMeta, {
    supported: true,
    required: false,
    configured: false,
    source: 'none',
    envVar: 'OLLAMA_API_KEY',
    updatedAt: null,
  });

  // 5. Unsupported (CLI) provider reports supported: false
  assert.deepEqual(store.getMetadata('claude', { supported: false, required: false }), {
    supported: false,
    required: false,
    configured: false,
    source: 'none',
  });
});

test('maskSecret handles >= 10 char keys, short keys, and whitespace', () => {
  assert.equal(maskSecret('AIzaSyD1234567890abcd7x9Q'), 'AIza••••7x9Q');
  assert.equal(maskSecret('  1234567890  '), '1234••••7890');
  assert.equal(maskSecret('123456789'), '••••89');
  assert.equal(maskSecret('1234'), '••••34');
  assert.equal(maskSecret('abc'), '••••');
  assert.equal(maskSecret(''), '••••');
});

test('captureAndStripProviderEnvKeys captures GEMINI_API_KEY, OLLAMA_API_KEY, and NIU_PROVIDER_KEY_* and deletes them from env', () => {
  const env: NodeJS.ProcessEnv = {
    GEMINI_API_KEY: '  gemini-secret-123  ',
    OLLAMA_API_KEY: 'ollama-secret-456',
    NIU_PROVIDER_KEY_CUSTOM_OPENROUTER: 'sk-or-custom-789',
    NIU_PROVIDER_KEY_EMPTY: '   ',
    PATH: '/usr/bin',
  };

  const captured = captureAndStripProviderEnvKeys(env);

  assert.deepEqual(captured.get('gemini-api'), { key: 'gemini-secret-123', envVar: 'GEMINI_API_KEY' });
  assert.deepEqual(captured.get('ollama'), { key: 'ollama-secret-456', envVar: 'OLLAMA_API_KEY' });
  assert.deepEqual(captured.get('custom-openrouter'), {
    key: 'sk-or-custom-789',
    envVar: 'NIU_PROVIDER_KEY_CUSTOM_OPENROUTER',
  });
  assert.equal(captured.has('empty'), false);

  assert.equal('GEMINI_API_KEY' in env, false);
  assert.equal('OLLAMA_API_KEY' in env, false);
  assert.equal('NIU_PROVIDER_KEY_CUSTOM_OPENROUTER' in env, false);
  assert.equal('NIU_PROVIDER_KEY_EMPTY' in env, false);
  assert.equal(env.PATH, '/usr/bin');
});
