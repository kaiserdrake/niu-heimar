import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AttachmentStore } from '../src/attachments.js';
import { HubDatabase } from '../src/db.js';
import { ProviderSecretStore } from '../src/providerSecrets.js';
import { ProviderRegistry } from '../src/providers.js';
import { ResearchConflictError, ResearchService, type ResearchSseEvent } from '../src/research.js';
import { AgentRouter } from '../src/routing.js';
import type { ResearchSourceRecord } from '../src/types.js';

function createTestEnv(prefix: string, opts?: { geminiKey?: string; routing?: Record<string, unknown> }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const rootDir = path.join(base, 'repo');
  const stateDir = path.join(base, 'state');
  fs.mkdirSync(path.join(rootDir, 'config'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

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
          capabilities: ['agent'],
          allowInWorkDomain: true,
          defaultModel: 'gemini-4-hydrogen-medium',
          cachedModels: [{ value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen Medium', kind: 'model' }],
        },
        {
          id: 'gemini-api',
          name: 'Google Gemini API',
          builtIn: true,
          enabled: true,
          transport: 'gemini-http',
          capabilities: ['research'],
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKeyEnv: 'GEMINI_API_KEY',
          allowInWorkDomain: true,
          defaultModel: 'gemini-4-hydrogen',
          cachedModels: [
            { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', kind: 'model' },
            { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', kind: 'model' },
          ],
        },
        {
          id: 'ollama',
          name: 'Ollama',
          builtIn: true,
          enabled: true,
          transport: 'ollama-http',
          capabilities: ['agent', 'research'],
          baseUrl: 'http://127.0.0.1:11434',
          allowInWorkDomain: true,
          defaultModel: 'qwen2.5-coder:32b',
          cachedModels: [{ value: 'qwen2.5-coder:32b', label: 'Qwen 2.5 Coder 32B', kind: 'model' }],
        },
      ],
    }),
  );

  fs.writeFileSync(
    path.join(rootDir, 'config/routing.json'),
    JSON.stringify(
      opts?.routing ?? {
        schemaVersion: 1,
        defaultOrchestrator: { provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' },
        researchDefault: { provider: 'gemini-api', model: 'gemini-4-hydrogen', grounding: 'auto' },
        roles: {},
      },
    ),
  );

  const db = new HubDatabase(stateDir);
  const secretStore = new ProviderSecretStore(stateDir);
  if (opts?.geminiKey) {
    secretStore.setKey('gemini-api', opts.geminiKey);
  }
  const providerRegistry = new ProviderRegistry(rootDir, {} as never, true, secretStore);
  const router = new AgentRouter(rootDir, undefined, providerRegistry);
  const attachments = new AttachmentStore(stateDir);
  const events: Array<{ event: string; payload: unknown }> = [];
  const service = new ResearchService({
    db,
    providerRegistry,
    providerSecrets: secretStore,
    getRouter: () => router,
    attachments,
    broadcastEvent: (event, payload) => events.push({ event, payload }),
  });

  return { base, rootDir, stateDir, db, secretStore, providerRegistry, router, service, events };
}

function makeSseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

test('HubDatabase creates normalized research tables and migrates legacy research_sessions once', (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-res-mig-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

  const legacyDb = new DatabaseSync(path.join(stateDir, 'hub.db'));
  legacyDb.exec(`
    CREATE TABLE research_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      messages_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacyDb
    .prepare(
      `INSERT INTO research_sessions (id, title, provider, model, archived, messages_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'res-legacy1',
      'Legacy Topic',
      'gemini-neon',
      'gemini-4-hydrogen-medium',
      0,
      JSON.stringify([
        { role: 'user', text: 'What is MCP?' },
        { role: 'assistant', text: 'Model Context Protocol.' },
      ]),
      '2026-12-01T00:00:00.000Z',
      '2026-12-01T01:00:00.000Z',
    );
  legacyDb.close();

  const db = new HubDatabase(stateDir);
  const tables = db.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'research_%'")
    .all() as Array<{ name: string }>;
  const tableNames = new Set(tables.map((r) => r.name));
  assert.equal(tableNames.has('research_topics'), true);
  assert.equal(tableNames.has('research_messages'), true);
  assert.equal(tableNames.has('research_runs'), true);

  const topic = db.getResearchTopic('res-legacy1');
  assert.ok(topic);
  assert.equal(topic.title, 'Legacy Topic');
  assert.equal(topic.provider, 'gemini-api');
  assert.equal(topic.model, 'gemini-4-hydrogen');
  assert.equal(topic.query_prompt, 'What is MCP?');

  const msgs = db.listResearchMessages('res-legacy1');
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[0].content, 'What is MCP?');
  assert.equal(msgs[1].role, 'assistant');
  assert.equal(msgs[1].content, 'Model Context Protocol.');

  // Re-opening HubDatabase is idempotent
  const db2 = new HubDatabase(stateDir);
  assert.equal(db2.listResearchMessages('res-legacy1').length, 2);
});

test('Research message edits and inclusive truncation respect topic boundaries and message order', (t) => {
  const { base, db, service } = createTestEnv('niu-res-edit-');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const { topic, messages } = service.promoteToTopic({
    messages: [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ],
  });
  const other = service.promoteToTopic({ title: 'Other' }).topic;
  const target = messages[1].id;
  assert.equal(db.updateResearchMessageContent(other.id, target, 'wrong'), false);
  assert.equal(db.deleteResearchMessagesFrom(other.id, target), false);
  assert.equal(db.updateResearchMessageContent(topic.id, target, 'edited'), true);
  assert.deepEqual(db.listResearchMessages(topic.id).map((m) => m.content), ['first', 'edited', 'third']);
  assert.equal(db.deleteResearchMessagesFrom(topic.id, target), true);
  assert.deepEqual(db.listResearchMessages(topic.id).map((m) => m.content), ['first']);
  assert.equal(db.deleteResearchMessagesFrom(topic.id, target), false);
});

test('ResearchService.streamEphemeralTurn streams SSE events and writes 0 rows to research tables', async (t) => {
  const env = createTestEnv('niu-res-eph-', { geminiKey: 'AIzaSyEphemeralTestKey12345678901234567' });
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    fs.rmSync(env.base, { recursive: true, force: true });
  });

  globalThis.fetch = (async () =>
    makeSseResponse([
      { candidates: [{ content: { parts: [{ text: 'MCP is ' }] } }] },
      {
        candidates: [
          {
            content: { parts: [{ text: 'Model Context Protocol.' }] },
            groundingMetadata: {
              webSearchQueries: ['what is MCP'],
              groundingChunks: [{ web: { uri: 'https://modelcontextprotocol.io/', title: 'MCP Docs' } }],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8 },
      },
    ])) as typeof fetch;

  const streamed: ResearchSseEvent[] = [];
  await env.service.streamEphemeralTurn(
    { messages: [{ role: 'user', content: 'What is MCP?' }] },
    (ev) => streamed.push(ev),
  );

  assert.equal(streamed[0]?.type, 'meta');
  assert.deepEqual(
    streamed.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text),
    ['MCP is ', 'Model Context Protocol.'],
  );
  const doneEv = streamed.find((e) => e.type === 'done') as Extract<ResearchSseEvent, { type: 'done' }> | undefined;
  assert.ok(doneEv);
  assert.equal(doneEv.text, 'MCP is Model Context Protocol.');
  assert.equal(doneEv.citations.length, 1);
  assert.deepEqual(doneEv.searchQueries, ['what is MCP']);
  assert.equal(doneEv.groundingUsed, true);

  // Strictly 0 rows written to research_topics, research_messages, research_runs
  const count = (tbl: string) =>
    (env.db.db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number }).c;
  assert.equal(count('research_topics'), 0);
  assert.equal(count('research_messages'), 0);
  assert.equal(count('research_runs'), 0);
});

test('ResearchService.promoteToTopic persists messages, citations, deduplicated sources_json, and default title snippet', (t) => {
  const env = createTestEnv('niu-res-promote-', { geminiKey: 'AIzaSyPromoteTestKey123456789012345678' });
  t.after(() => fs.rmSync(env.base, { recursive: true, force: true }));

  const longPrompt =
    'Compare SQLite WAL mode performance against PostgreSQL for local desktop apps with heavy concurrent reads';
  const promoted = env.service.promoteToTopic({
    messages: [
      { role: 'user', content: longPrompt },
      {
        role: 'assistant',
        content: 'SQLite WAL allows concurrent readers...',
        citations: [
          { title: 'SQLite WAL', url: 'https://sqlite.org/wal.html?utm_source=google&utm_medium=cpc' },
          { title: 'SQLite WAL', url: 'https://sqlite.org/wal.html' },
        ],
        searchQueries: ['sqlite wal performance'],
      },
    ],
  });

  assert.match(promoted.topic.id, /^res-/);
  assert.equal(promoted.topic.title.length <= 60, true);
  assert.equal(promoted.topic.title.endsWith('...'), true);
  assert.equal(promoted.messages.length, 2);

  const sources = JSON.parse(promoted.topic.sources_json) as ResearchSourceRecord[];
  assert.equal(sources.length, 1);
  assert.equal(sources[0].url, 'https://sqlite.org/wal.html');
});

test('ResearchService.refreshTopic handles first curation, delta refresh, 409 conflict, and secret redaction', async (t) => {
  const secret = 'AIzaSySuperSecretKey123456789012345678901';
  const env = createTestEnv('niu-res-refresh-', { geminiKey: secret });
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    fs.rmSync(env.base, { recursive: true, force: true });
  });

  const { topic } = env.service.promoteToTopic({
    title: 'AI Agentic Trends',
    queryPrompt: 'Current trends in AI agentic development',
    trackingEnabled: true,
    messages: [{ role: 'user', content: 'Summarize AI agentic trends' }],
  });

  // 1. First curation run
  globalThis.fetch = (async () =>
    makeSseResponse([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    hasNewInfo: true,
                    deltaMarkdown: 'Initial synthesis of agentic trends.',
                    updatedBriefMarkdown: '# Living Brief\n\n- Trend A (2026)',
                  }),
                },
              ],
            },
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: 'https://example.com/post?utm_source=x&fbclid=123', title: 'Agent Post' } },
                { web: { uri: 'https://example.com/post/', title: 'Agent Post' } },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 30 },
      },
    ])) as typeof fetch;

  const first = await env.service.refreshTopic(topic.id);
  assert.equal(first.run.status, 'done');
  assert.equal(first.run.has_new_info, 1);
  assert.equal(first.topic.brief_markdown, '# Living Brief\n\n- Trend A (2026)');
  assert.ok(first.topic.last_refreshed_at);
  assert.match(first.message?.content || '', /^### Refresh · /);

  const firstSources = JSON.parse(first.topic.sources_json) as ResearchSourceRecord[];
  assert.equal(firstSources.length, 1);
  assert.equal(firstSources[0].url, 'https://example.com/post');

  // 2. Subsequent delta refresh (no new info preserves prior brief_markdown and sets since_at)
  let capturedBody = '';
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    capturedBody = String(init?.body || '');
    return makeSseResponse([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    hasNewInfo: false,
                    deltaMarkdown: 'No major changes since last check.',
                    updatedBriefMarkdown: '# Living Brief\n\n- Trend A (2026)',
                  }),
                },
              ],
            },
          },
        ],
      },
    ]);
  }) as typeof fetch;

  const second = await env.service.refreshTopic(topic.id);
  assert.equal(second.run.status, 'no_changes');
  assert.equal(second.run.since_at, first.topic.last_refreshed_at);
  assert.equal(second.topic.brief_markdown, '# Living Brief\n\n- Trend A (2026)');
  assert.equal(capturedBody.includes('Previous refresh date (since_at)'), true);
  assert.equal(capturedBody.includes('Trend A (2026)'), true);
  assert.equal(env.db.listResearchRuns(topic.id).length, 2);

  // 3. Concurrent refresh throws 409 ResearchConflictError
  let releaseFirst!: () => void;
  const barrier = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  globalThis.fetch = (async () => {
    await barrier;
    return makeSseResponse([
      {
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ hasNewInfo: false, deltaMarkdown: 'ok', updatedBriefMarkdown: 'ok' }) }],
            },
          },
        ],
      },
    ]);
  }) as typeof fetch;

  const inFlight = env.service.refreshTopic(topic.id);
  await assert.rejects(
    () => env.service.refreshTopic(topic.id),
    (err: unknown) => err instanceof ResearchConflictError && err.statusCode === 409,
  );
  releaseFirst();
  await inFlight;

  // 4. Upstream HTTP error redacts API keys before throwing or saving to research_runs.error
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: `Rejected key ${secret} and Bearer abcdefghijklmnop123456 and sk-1234567890abcdefghijklmnop`,
      }),
      { status: 500, statusText: 'Internal Server Error' },
    )) as typeof fetch;

  await assert.rejects(() => env.service.refreshTopic(topic.id), (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    assert.equal(msg.includes(secret), false);
    assert.equal(msg.includes('abcdefghijklmnop123456'), false);
    assert.equal(msg.includes('sk-1234567890abcdefghijklmnop'), false);
    assert.match(msg, /\[REDACTED\]/);
    return true;
  });

  const latestRun = env.db.listResearchRuns(topic.id)[0];
  assert.equal(latestRun.status, 'error');
  assert.equal((latestRun.error || '').includes(secret), false);
  assert.match(latestRun.error || '', /\[REDACTED\]/);
});

test('AgentRouter.resolveResearchRoute resolves override -> default -> fallback and never falls back to gemini-neon', (t) => {
  // Case A: primary gemini-api has key + fallback ollama
  const envA = createTestEnv('niu-res-route-a-', {
    geminiKey: 'AIzaSyRouteTestKey123456789012345678901',
    routing: {
      schemaVersion: 1,
      defaultOrchestrator: { provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' },
      researchDefault: {
        provider: 'gemini-api',
        model: 'gemini-4-hydrogen',
        grounding: 'auto',
        fallback: { provider: 'ollama', model: 'qwen2.5-coder:32b' },
      },
      roles: {},
    },
  });
  t.after(() => fs.rmSync(envA.base, { recursive: true, force: true }));

  const defaultRoute = envA.router.resolveResearchRoute();
  assert.equal(defaultRoute.provider, 'gemini-api');
  assert.equal(defaultRoute.model, 'gemini-4-hydrogen');
  assert.equal(defaultRoute.source, 'default');
  assert.deepEqual(defaultRoute.fallback, { provider: 'ollama', model: 'qwen2.5-coder:32b' });

  const overrideRoute = envA.router.resolveResearchRoute({ provider: 'ollama', model: 'qwen2.5-coder:32b', grounding: 'off' });
  assert.equal(overrideRoute.provider, 'ollama');
  assert.equal(overrideRoute.grounding, 'off');
  assert.equal(overrideRoute.source, 'override');

  // Explicit override to gemini-neon never routes to gemini-neon; falls back to valid configured fallback
  const rejectedOverride = envA.router.resolveResearchRoute({
    provider: 'gemini-neon',
    model: 'gemini-4-hydrogen-medium',
  });
  assert.equal(rejectedOverride.provider, 'ollama');
  assert.equal(rejectedOverride.usedFallback, true);
  assert.equal(rejectedOverride.source, 'fallback');

  // Case B: primary gemini-api missing key falls back to ollama
  const envB = createTestEnv('niu-res-route-b-', {
    routing: {
      schemaVersion: 1,
      defaultOrchestrator: { provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' },
      researchDefault: {
        provider: 'gemini-api',
        model: 'gemini-4-hydrogen',
        fallback: { provider: 'ollama', model: 'qwen2.5-coder:32b' },
      },
      roles: {},
    },
  });
  t.after(() => fs.rmSync(envB.base, { recursive: true, force: true }));

  const fallbackRoute = envB.router.resolveResearchRoute();
  assert.equal(fallbackRoute.provider, 'ollama');
  assert.equal(fallbackRoute.usedFallback, true);
  assert.equal(fallbackRoute.source, 'fallback');

  // Case C: legacy gemini-neon researchDefault with no valid fallback throws instead of routing to gemini-neon
  const envC = createTestEnv('niu-res-route-c-', {
    routing: {
      schemaVersion: 1,
      defaultOrchestrator: { provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' },
      researchDefault: { provider: 'gemini-neon', model: 'gemini-4-hydrogen-medium' },
      roles: {},
    },
  });
  t.after(() => fs.rmSync(envC.base, { recursive: true, force: true }));

  assert.throws(() => envC.router.resolveResearchRoute(), /Research default gemini-neon/);
});
