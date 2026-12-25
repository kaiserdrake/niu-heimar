import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProviderSecretStore } from '../src/providerSecrets.js';
import { ProviderRegistry } from '../src/providers.js';

function createTempDirs(prefix: string): { rootDir: string; stateDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const rootDir = path.join(base, 'repo');
  const stateDir = path.join(base, 'state');
  fs.mkdirSync(path.join(rootDir, 'config'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return { rootDir, stateDir };
}

test('lead provider permission requires explicit WORK access and ignores enablement', (t) => {
  const { rootDir, stateDir } = createTempDirs('niu-prov-work-');
  t.after(() => fs.rmSync(path.dirname(rootDir), { recursive: true, force: true }));
  fs.writeFileSync(path.join(rootDir, 'config/providers.json'), JSON.stringify({
    schemaVersion: 1,
    providers: [
      { id: 'claude', name: 'Claude', transport: 'cli', enabled: false, allowInWorkDomain: true, cachedModels: [] },
      { id: 'codex', name: 'Codex', transport: 'cli', enabled: true, allowInWorkDomain: false, cachedModels: [] },
    ],
  }));
  const registry = new ProviderRegistry(rootDir, {} as never, true, new ProviderSecretStore(stateDir));
  assert.equal(registry.isProviderAllowed('claude', 'WORK'), true);
  for (const id of ['codex', 'unknown-provider']) {
    assert.equal(registry.isProviderAllowed(id, 'WORK'), false);
    assert.equal(registry.isProviderAllowed(id, 'PERSONAL'), true);
    assert.equal(registry.isProviderAllowed(id, 'EXTRAS'), true);
  }
});

test('gemini-api auto-seeds without colliding with retired gemini -> gemini-neon migration', (t) => {
  const { rootDir, stateDir } = createTempDirs('niu-prov-seed-');
  t.after(() => fs.rmSync(path.dirname(rootDir), { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(rootDir, 'config/providers.json'),
    JSON.stringify({
      schemaVersion: 1,
      onboardingCompleted: true,
      onboardingCompletedAt: '2026-01-01T00:00:00.000Z',
      providers: [
        { id: 'claude', name: 'Claude', builtIn: true, enabled: true, transport: 'cli', defaultModel: 'sonnet', cachedModels: [] },
        { id: 'gemini', name: 'Gemini (Legacy)', builtIn: true, enabled: true, transport: 'cli', defaultModel: 'auto', cachedModels: [] },
        { id: 'gemini-neon', name: 'Antigravity', builtIn: true, enabled: true, transport: 'cli', defaultModel: 'gemini-4-hydrogen-medium', cachedModels: [] },
        { id: 'ollama', name: 'Ollama', builtIn: true, enabled: true, transport: 'ollama-http', baseUrl: 'http://127.0.0.1:11434', defaultModel: 'qwen2.5-coder:32b', cachedModels: [] },
      ],
    }),
  );

  const envKeys = new Map<string, { key: string; envVar: string }>([
    ['gemini-api', { key: 'AIzaSyEnvKeyForAutoEnable123456789012345', envVar: 'GEMINI_API_KEY' }],
  ]);
  const secretStore = new ProviderSecretStore(stateDir, envKeys);
  const registry = new ProviderRegistry(rootDir, {} as never, true, secretStore);

  assert.equal(registry.getProvider('gemini'), undefined);
  assert.ok(registry.getProvider('gemini-neon'));

  const geminiApi = registry.getProvider('gemini-api');
  assert.ok(geminiApi);
  assert.equal(geminiApi.transport, 'gemini-http');
  assert.equal(geminiApi.enabled, true);
  assert.deepEqual(geminiApi.capabilities, ['research']);
  assert.equal(geminiApi.apiKey.configured, true);
  assert.equal(geminiApi.apiKey.source, 'env');
});

test('capabilities filtering separates agent and research providers in validateRouteTarget', (t) => {
  const { rootDir, stateDir } = createTempDirs('niu-prov-caps-');
  t.after(() => fs.rmSync(path.dirname(rootDir), { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(rootDir, 'config/providers.json'),
    JSON.stringify({
      schemaVersion: 1,
      onboardingCompleted: true,
      onboardingCompletedAt: '2026-01-01T00:00:00.000Z',
      providers: [
        {
          id: 'gemini-neon',
          name: 'Antigravity',
          builtIn: true,
          enabled: true,
          transport: 'cli',
          allowInWorkDomain: true,
          defaultModel: 'gemini-4-hydrogen-medium',
          cachedModels: [{ value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen Medium', kind: 'model' }],
        },
        {
          id: 'opencode',
          name: 'OpenCode',
          builtIn: true,
          enabled: true,
          transport: 'cli',
          allowInWorkDomain: true,
          defaultModel: 'opencode/test-free',
          cachedModels: [{ value: 'opencode/test-free', label: 'Test', kind: 'model' }],
        },
        {
          id: 'gemini-api',
          name: 'Google Gemini API',
          builtIn: true,
          enabled: true,
          transport: 'gemini-http',
          capabilities: ['research'],
          allowInWorkDomain: true,
          defaultModel: 'gemini-4-hydrogen',
          cachedModels: [{ value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', kind: 'model' }],
        },
        {
          id: 'ollama',
          name: 'Ollama',
          builtIn: true,
          enabled: true,
          transport: 'ollama-http',
          capabilities: ['agent', 'research'],
          allowInWorkDomain: true,
          defaultModel: 'qwen2.5-coder:32b',
          cachedModels: [{ value: 'qwen2.5-coder:32b', label: 'Qwen 2.5 Coder 32B', kind: 'model' }],
        },
      ],
    }),
  );

  const secretStore = new ProviderSecretStore(stateDir);
  const registry = new ProviderRegistry(rootDir, {} as never, true, secretStore);

  // Research can run some CLIs, and they gain the capability even in configs saved before that.
  assert.deepEqual(registry.getProvider('gemini-neon')?.capabilities, ['agent', 'research']);
  assert.deepEqual(registry.getProvider('opencode')?.capabilities, ['agent']);
  assert.deepEqual(registry.getProvider('gemini-api')?.capabilities, ['research']);
  assert.deepEqual(registry.getProvider('ollama')?.capabilities, ['agent', 'research']);

  assert.equal(
    registry.validateRouteTarget({ provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' }, undefined, { capability: 'research' }),
    'ok',
  );
  // A CLI that Research cannot run is still rejected
  assert.equal(
    registry.validateRouteTarget({ provider: 'opencode', model: 'opencode/test-free' }, undefined, { capability: 'research' }),
    'research-unsupported',
  );

  // gemini-api requires an API key
  assert.equal(
    registry.validateRouteTarget({ provider: 'gemini-api', model: 'gemini-4-hydrogen' }, undefined, { capability: 'research' }),
    'api-key-missing',
  );

  secretStore.setKey('gemini-api', 'AIzaSyValidTestKey1234567890123456789012');
  assert.equal(
    registry.validateRouteTarget({ provider: 'gemini-api', model: 'gemini-4-hydrogen' }, undefined, { capability: 'research' }),
    'ok',
  );

  // ollama supports both agent and research
  assert.equal(
    registry.validateRouteTarget({ provider: 'ollama', model: 'qwen2.5-coder:32b' }, undefined, { capability: 'agent' }),
    'ok',
  );
  assert.equal(
    registry.validateRouteTarget({ provider: 'ollama', model: 'qwen2.5-coder:32b' }, undefined, { capability: 'research' }),
    'ok',
  );
});

test('gemini-http health check and /v1beta/models parser use x-goog-api-key header and filter non-generateContent models', async (t) => {
  const seenRequests: Array<{ url: string; apiKeyHeader: string | string[] | undefined }> = [];
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '';
    seenRequests.push({ url: reqUrl, apiKeyHeader: req.headers['x-goog-api-key'] });

    // Never pass API key in query string
    assert.equal(reqUrl.includes('key='), false);

    if (req.headers['x-goog-api-key'] !== 'AIzaSyGoodKey1234567890123456789012345') {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'API key not valid' } }));
      return;
    }

    if (reqUrl.includes('pageToken=page2')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/imagen-3.0-generate-002',
              displayName: 'Imagen 3',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        models: [
          {
            name: 'models/gemini-4-hydrogen',
            displayName: 'Gemini 4 Hydrogen',
            description: 'Fast multimodal model',
            supportedGenerationMethods: ['generateContent', 'countTokens'],
          },
          {
            name: 'models/text-embedding-004',
            displayName: 'Text Embedding 004',
            supportedGenerationMethods: ['embedContent'],
          },
          {
            name: 'models/gemini-embedding-001',
            displayName: 'Gemini Embedding 001',
            supportedGenerationMethods: ['generateContent', 'embedContent'],
          },
        ],
        nextPageToken: 'page2',
      }),
    );
  });

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { rootDir, stateDir } = createTempDirs('niu-prov-http-');
  t.after(() => {
    server.close();
    fs.rmSync(path.dirname(rootDir), { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fs.writeFileSync(
    path.join(rootDir, 'config/providers.json'),
    JSON.stringify({
      schemaVersion: 1,
      onboardingCompleted: true,
      onboardingCompletedAt: '2026-01-01T00:00:00.000Z',
      providers: [
        {
          id: 'gemini-api',
          name: 'Google Gemini API',
          builtIn: true,
          enabled: true,
          transport: 'gemini-http',
          capabilities: ['research'],
          baseUrl,
          apiKeyEnv: 'GEMINI_API_KEY',
          allowInWorkDomain: true,
          defaultModel: 'gemini-4-hydrogen',
          cachedModels: [],
        },
      ],
    }),
  );

  const secretStore = new ProviderSecretStore(stateDir);
  const registry = new ProviderRegistry(rootDir, { checkAll: async () => ({ dependencies: [] }) } as never, true, secretStore);

  // 1. No key configured
  const missingRes = await registry.checkAll(['gemini-api']);
  assert.equal(missingRes.providers[0].status?.ready, false);
  assert.equal(missingRes.providers[0].status?.authOk, false);
  assert.match(missingRes.providers[0].status?.error || '', /API key required/);

  // 2. Rejected key (HTTP 401)
  secretStore.setKey('gemini-api', 'AIzaSyBadKey000000000000000000000000000');
  const badRes = await registry.checkAll(['gemini-api']);
  assert.equal(badRes.providers[0].status?.ready, false);
  assert.equal(badRes.providers[0].status?.authOk, false);
  assert.match(badRes.providers[0].status?.error || '', /API key rejected \(HTTP 401\)/);

  // 3. Valid key (HTTP 200)
  secretStore.setKey('gemini-api', 'AIzaSyGoodKey1234567890123456789012345');
  const goodRes = await registry.checkAll(['gemini-api']);
  assert.equal(goodRes.providers[0].status?.endpointReachable, true);
  assert.equal(goodRes.providers[0].status?.authOk, true);
  assert.equal(goodRes.providers[0].status?.ready, true);

  // 4. Paginated /v1beta/models fetch & filtering
  const fetched = await registry.fetchModels('gemini-api');
  const values = fetched.models.map((m) => m.value);
  assert.equal(values.includes('gemini-4-hydrogen'), true);
  assert.equal(values.includes('gemini-2.5-pro'), true);
  assert.equal(values.includes('text-embedding-004'), false);
  assert.equal(values.includes('gemini-embedding-001'), false);
  assert.equal(values.includes('imagen-3.0-generate-002'), false);
  assert.ok(seenRequests.every((r) => !r.url.includes('key=') && typeof r.apiKeyHeader === 'string'));
});
