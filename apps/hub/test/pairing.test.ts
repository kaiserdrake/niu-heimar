import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import Fastify, { type FastifyRequest } from 'fastify';
import {
  createPairingCode, isPairingRequiredForRequest, listPairedClients, listPendingCodes,
  pairingFilePath, readPairingState, registerPairing, revokeClient,
} from '../src/pairing.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-pair-'));
process.env.NIU_STATE_DIR = tmp;
const app = Fastify();
registerPairing(app);
app.get('/api/private', async () => ({ ok: true }));
after(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  delete process.env.NIU_PAIRING_MODE;
  fs.rmSync(pairingFilePath(), { force: true });
});

const browser = { host: 'localhost:8765', 'sec-fetch-site': 'same-origin' };
const redeem = (code: string, label?: string) => app.inject({
  method: 'POST', url: '/api/pair/redeem', payload: { code, label },
  headers: { ...browser, 'x-forwarded-proto': 'https', 'user-agent': 'test browser' },
});
const clients = (headers = {}) => app.inject({ url: '/api/pair/clients', headers: { ...browser, ...headers } });

test('private state, default expiry, normalized code and single concurrent redemption', async () => {
  const { code, expiresAt } = await createPairingCode({ label: 'Laptop' });
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(expiresAt - listPendingCodes()[0].createdAt, 600_000);
  assert.equal(fs.statSync(pairingFilePath()).mode & 0o777, 0o600);
  const normalized = code.toLowerCase().replace('-', ' ');
  const responses = await Promise.all([redeem(normalized), redeem(normalized)]);
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 401]);
  const res = responses.find(r => r.statusCode === 200)!;
  assert.equal(res.json().client.label, 'Laptop');
  assert.equal(listPendingCodes().length, 0);
  assert.ok(readPairingState().codes[0].usedAt);
  const cookie = String(res.headers['set-cookie']);
  assert.match(cookie, /^niu_pair=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/);
  const token = res.cookies[0].value;
  const file = fs.readFileSync(pairingFilePath(), 'utf8');
  for (const secret of [code, code.replace('-', ''), token]) assert.ok(!file.includes(secret));
  assert.deepEqual((await clients()).json(), { error: 'Browser pairing required', code: 'pairing_required' });
  const result = await clients({ cookie: 'other=x; niu_pair=' + token });
  assert.equal(result.json().clients[0].userAgent, 'test browser');
  assert.ok(!result.body.includes('tokenHash'));
  const auth = { authorization: 'Bearer ' + token };
  assert.equal((await clients(auth)).statusCode, 200);
  assert.equal(await revokeClient(res.json().client.id), true);
  assert.equal((await clients(auth)).statusCode, 401);
});

test('expired codes cannot be redeemed', async t => {
  const { code, expiresAt } = await createPairingCode({ ttlMinutes: 1 });
  t.mock.method(Date, 'now', () => expiresAt);
  assert.equal(listPendingCodes().length, 0);
  assert.equal((await redeem(code)).statusCode, 401);
});

test('backoff doubles after five failures, caps at 15 minutes and resets on success', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { code } = await createPairingCode({ ttlMinutes: 90 });
  for (let i = 0; i < 4; i++) assert.equal((await redeem('wrong')).statusCode, 401);
  for (const seconds of [30, 60, 120, 240, 480, 900, 900]) {
    assert.equal((await redeem('wrong')).statusCode, 401);
    const locked = await redeem(code);
    assert.equal(locked.statusCode, 429);
    assert.equal(locked.json().retryAfter, seconds);
    now += seconds * 1000;
  }
  assert.equal((await redeem(code)).statusCode, 200);
  assert.equal(readPairingState().failedAttempts, 0);
});

test('request gate distinguishes direct CLI, browsers and proxies', async () => {
  const gate = (headers = {}, remoteAddress = '127.0.0.1', url = '/api/private', method = 'GET') =>
    isPairingRequiredForRequest({ socket: { remoteAddress }, headers: { host: 'localhost', ...headers }, url, method } as FastifyRequest);
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(gate({}, ip), false);
  for (const name of ['origin', 'sec-fetch-site']) assert.equal(gate({ [name]: '' }), true);
  // Node's undici fetch sends sec-fetch-mode: cors on loopback CLI calls without origin/sec-fetch-site.
  assert.equal(gate({ 'sec-fetch-mode': 'cors' }), false);
  for (const url of ['/api/health?x', '/api/pair/status', '/', '/app.js']) assert.equal(gate(browser, '10.1.1.1', url), false);
  assert.equal(gate(browser, '10.1.1.1', '/api/pair/redeem', 'POST'), false);
  for (const url of ['/ws/events', '/mcp', '/api/private', '/%61pi/private']) {
    assert.equal((await app.inject({ url, headers: browser })).statusCode, 401);
  }
  process.env.NIU_PAIRING_MODE = 'remote';
  assert.equal(gate(browser), false);
  assert.equal(gate({}, '10.1.1.1'), true);
  for (const name of ['x-forwarded-for', 'x-forwarded-host', 'tailscale-user-login', 'host']) {
    assert.equal(gate({ [name]: 'proxy' }), true);
  }
  process.env.NIU_PAIRING_MODE = 'off';
  assert.equal(gate(browser, '10.1.1.1'), false);
});

test('status, deletion and logout invalidate credentials', async () => {
  const first = await redeem((await createPairingCode()).code, 'First');
  const second = await redeem((await createPairingCode()).code);
  const headers = { ...browser, cookie: 'niu_pair=' + second.cookies[0].value };
  const status = async () => (await app.inject({ url: '/api/pair/status', headers })).json();
  assert.equal((await status()).paired, true);
  const url = '/api/pair/clients/' + first.json().client.id;
  assert.equal((await app.inject({ method: 'DELETE', url, headers })).statusCode, 200);
  const logout = await app.inject({ method: 'POST', url: '/api/pair/logout', headers });
  assert.match(String(logout.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await status()).paired, false);
  assert.equal(listPairedClients().length, 0);
});

test('host CLI shares live state and lists only pending metadata', async () => {
  const cli = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', 'scripts/pair.mjs', ...args], {
    cwd: new URL('../../../', import.meta.url), encoding: 'utf8',
    env: { ...process.env, NIU_PUBLIC_URL: 'https://example.test' },
  });
  const output = cli('--label', 'Tablet', '--ttl', '2');
  assert.match(output, /https:\/\/example.test/);
  const code = output.match(/code: (\S+)/)![1];
  assert.match(cli('list'), /Tablet/);
  assert.ok(!cli('list').includes(code));
  await redeem(code);
  assert.match(cli('status'), /Paired clients:\s+1/);
  cli('revoke', 'all');
  assert.equal(listPairedClients().length, 0);
});
