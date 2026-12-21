import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { briefEmbeds, createDiscord, quotaDetail, isQuiet, quietWindow, validWebhook } from '../src/discord.js';

const fake = 'https://discord.com/api/webhooks/123/dummy';
const date = (h: number, m = 0) => new Date(2026, 0, 1, h, m);

test('local quiet hours include start and exclude end', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const [label, expected] of [
    ['22:00-07:00', [true, true, false, false, true]],
    ['07:00-22:00', [false, false, true, true, false]],
    ['', [false, false, false, false, false]],
    ['24:01-06:00', [false, false, false, false, false]],
  ] as const) {
    const window = quietWindow(label);
    assert.deepEqual([date(0), date(6,59), date(7), date(21,59), date(22)].map(d => isQuiet(window,d)), expected);
  }
  assert.equal(warn.mock.callCount(), 1);
});

test('only plain HTTPS Discord webhook URLs', () => {
  assert.ok(validWebhook(fake));
  assert.ok(validWebhook(fake.replace('discord.', 'discordapp.')));
  for (const url of [fake.replace('https', 'http'), fake.replace('.com', '.com.evil'),
    fake.replace('discord', 'user@discord'), fake + '?redirect', fake + '/more', fake.replace('dummy','..')]) {
    assert.equal(validWebhook(url), false);
  }
});

function setup(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = date(12).getTime();
  const messages: string[] = [];
  const restart = () => createDiscord(dir, {
    DISCORD_WEBHOOK_NEEDS_YOU: fake, DISCORD_WEBHOOK_LIMITS: fake, DISCORD_WEBHOOK_ALERTS: fake, DISCORD_WEBHOOK_BRIEFS: fake,
    DISCORD_QUIET_HOURS: '22:00-07:00',
  }, async (_, init) => {
    const data = JSON.parse(String(init?.body));
    assert.deepEqual(data.allowed_mentions, { parse: [] });
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    messages.push(data.content);
    return new Response(null, { status: 204 });
  }, () => time);
  return { messages, restart, advance: (ms: number) => time += ms };
}

const work = { id: 'internal-id', domain: 'WORK', title: 'private', name: 'private' };

test('delay, early cancellation, one generic WORK notice per episode', t => {
  const { messages, restart, advance } = setup(t);
  const d = restart();
  d.blocked([work]);
  advance(59000);
  d.blocked([work]);
  d.blocked([]);
  advance(1000);
  d.blocked([work]);
  assert.deepEqual(messages, []);
  advance(60000);
  d.blocked([work]);
  advance(60000);
  d.blocked([work]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /WORK`.*\n.*waiting for input/s);
  assert.doesNotMatch(messages[0], /private/);
  d.blocked([]);
  d.blocked([work]);
  advance(60000);
  d.blocked([work]);
  assert.equal(messages.length, 2);
});

test('quiet queue survives restart, drops resolved agents and sends one summary per channel', async t => {
  const { messages, restart, advance } = setup(t);
  const d = restart();
  advance(10 * 3600000);
  d.blocked([work, { ...work, id: 'resolved' }]);
  advance(60000);
  d.blocked([work, { ...work, id: 'resolved' }]);
  d.limit('codex', true);
  d.limit('claude', true);
  d.health({ status: 'unhealthy' });
  const brief = { kind: 'topic_refreshed', topicId: 'res-1', title: 'Findings' } as const;
  d.brief(brief);
  d.brief(brief);
  await d.flush();
  assert.equal(messages.length, 0);
  const result = await d.test();
  assert.deepEqual(Object.values(result), Array(4).fill({ ok: true, status: 204 }));
  assert.deepEqual(messages.splice(0), ['9hub test — needs_you', '9hub test — limits', '9hub test — alerts', '9hub test — briefs']);
  const next = restart();
  next.limit('codex', true);
  advance(9 * 3600000);
  next.blocked([work]);
  await next.flush();
  await next.flush();
  assert.equal(messages.length, 4);
  assert.match(messages[0], /need input: 1$/);
  assert.match(messages[1], /quota errors: 2$/);
  assert.match(messages[2], /— alerts: 1$/);
  assert.match(messages[3], /research announcements: 1$/);
  const again = restart();
  again.blocked([work]);
  advance(60000);
  again.blocked([work]);
  again.blocked([]);
  await again.flush();
  assert.equal(messages.length, 4);
});

test('new topics go to alerts, updates to briefs, redacted before posting', async () => {
  const messages: string[] = [];
  const alerts = fake + 'a';
  const urls: string[] = [];
  const d = createDiscord('', { DISCORD_WEBHOOK_BRIEFS: fake, DISCORD_WEBHOOK_ALERTS: alerts }, async (url, init) => {
    urls.push(String(url));
    messages.push(JSON.parse(String(init?.body)).content);
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(d.configured, { needs_you: false, limits: false, alerts: true, briefs: true });
  const topic = { topicId: 'res-1', title: 'A `topic`' };
  d.brief({ ...topic, kind: 'topic_created' });
  d.brief({
    ...topic, kind: 'topic_refreshed', provider: 'gemini-api', model: 'flash', newSourcesCount: 2,
    summary: 'glpat-abcdefghijklmnopqrst\n' + 'x'.repeat(500),
  });
  assert.match(messages[0], /Research topic saved.*`A 'topic'`\n`res-1`$/);
  assert.match(messages[1], /Research brief updated.*\n`res-1` · \+2 new sources · `gemini-api` · `flash`/);
  // Same layout as /brief: header, then the whole update without clipping.
  assert.ok(messages[1].endsWith('\n\n[REDACTED]\n' + 'x'.repeat(500)));
  assert.deepEqual(urls, [alerts, fake]);
});

test('postBrief sends immediately, redacts secrets, and reports missing configuration', async () => {
  const messages: string[] = [];
  const d = createDiscord('', { DISCORD_WEBHOOK_BRIEFS: fake, DISCORD_QUIET_HOURS: '00:00-23:59' }, async (_, init) => {
    messages.push(String(init?.body));
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await d.postBrief({ title: 'Findings', topicId: 'topic-1', source: 'Research', summary: 'token glpat-abcdefghijklmnopqrst' }), { ok: true, status: 204, configured: true });
  assert.match(messages[0], /Findings.*topic-1.*Research/);
  assert.match(messages[0], /\[REDACTED\]/);
  const missing = createDiscord('', {}, async () => new Response(null, { status: 204 }));
  assert.deepEqual(await missing.postBrief({ summary: 'summary' }), { ok: false, status: 0, configured: false });
});

test('briefEmbeds gives each section a block and spaces out news items', () => {
  const [embeds] = briefEmbeds('Intro\n\n---\n### 1. Models\n* **A:** one\n  * nested\n* **B:** two\n## Agents\nText');
  assert.deepEqual(embeds.map(({ color, ...e }) => e), [
    { description: 'Intro' },
    { title: '1. Models', description: '**A:** one\n  * nested\n\n**B:** two' },
    { title: 'Agents', description: 'Text' },
  ]);
  const long = briefEmbeds(Array.from({ length: 30 }, (_, i) => `- item-${i} ${'x'.repeat(300)}`).join('\n'));
  assert.ok(long.length > 1);
  for (const message of long) assert.ok(message.reduce((n, e) => n + e.description!.length, 0) <= 6000);
  assert.equal(long.flat().map(e => e.description).join('\n').match(/item-/g)!.length, 30);
});

test('failed tests expose only status and continue across channels', async () => {
  const d = createDiscord('', { DISCORD_WEBHOOK_ALERTS: fake, DISCORD_WEBHOOK_BRIEFS: fake }, async () => { throw Error('private'); });
  d.brief({ kind: 'topic_created', topicId: 'res-1', title: 'Findings' });
  assert.deepEqual(Object.values(await d.test()), Array(4).fill({ ok: false, status: 0 }));
});

test('quota and fallback share a provider throttle, health resets after recovery', t => {
  const { messages, restart, advance } = setup(t);
  const d = restart();
  d.limit('codex', true);
  d.limit('codex', true);
  d.limit('claude', true);
  d.limit('claude');
  advance(3600000);
  d.limit('codex', true);
  d.health({ status: 'unhealthy' });
  d.health({ status: 'unhealthy' });
  d.health({ status: 'healthy' });
  d.health({ status: 'unhealthy' });
  d.health({ status: 'degraded' });
  assert.equal(messages.length, 5);
  assert.match(messages[0], /\*\*codex\*\* hit its quota/);
  assert.match(messages[1], /\*\*claude\*\* hit its quota/);
  assert.match(messages[2], /\*\*codex\*\* hit its quota/);
  assert.deepEqual(messages.slice(3), ['🩺 **Hub health: unhealthy**', '🩺 **Hub health: unhealthy**']);
});

test('PERSONAL needs-you names project, session, agent and prompt; WORK only with opt-in', t => {
  const { messages, restart, advance } = setup(t);
  const d = restart();
  const personal = { id: 'p1', domain: 'PERSONAL', session: 'Fix login', project: 'niu-heimar', agent: 'impl', role: 'implementer', provider: 'codex', prompt: 'Allow  rm -rf build?\nsecret glpat-abcdefghijklmnopqrst' };
  d.blocked([personal, { ...personal, id: 'w1', domain: 'WORK' }]);
  advance(120000);
  d.blocked([personal, { ...personal, id: 'w1', domain: 'WORK' }]);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /\*\*Where:\*\* `niu-heimar` › `Fix login`/);
  assert.match(messages[0], /\*\*Agent:\*\* `impl` · `implementer` · `codex`/);
  assert.match(messages[0], /> Allow rm -rf build\?/);
  assert.doesNotMatch(messages[0], /glpat-abcdefghijklmnopqrst/);
  assert.doesNotMatch(messages[1], /niu-heimar|Fix login|rm -rf/);
});

test('health alert lists failing checks and quota detail shows window and reset', t => {
  const { messages, restart } = setup(t);
  const d = restart();
  d.health({ status: 'unhealthy', checks: [
    { name: 'glab', status: 'warn', detail: 'not signed in' }, { name: 'db', status: 'ok', detail: 'fine' },
    { name: 'hub', status: 'fail', detail: 'unreachable' }] });
  assert.match(messages[0], /unhealthy\*\*\n🔴 \*\*hub\*\* — `unreachable`$/);
  const detail = quotaDetail({ provider: 'codex', displayName: 'c', available: true, checkedAt: '', limits: [
    { id: 'a', label: '5h', window: '5h', usedPct: 97.2, remainingPct: 3, resetsAt: new Date(1000 + 130 * 60000).toISOString(), severity: 'critical' }] }, 1000);
  assert.equal(detail, '5h 97% used, resets in 2h 10m');
});
