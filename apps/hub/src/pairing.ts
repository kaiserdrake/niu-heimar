import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const labelOf = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 128) : '';

interface PairingCode {
  codeHash: string;
  label?: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

export interface PairedClientRecord {
  id: string;
  tokenHash: string;
  label: string;
  userAgent: string;
  remoteIp: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface PairingState {
  codes: PairingCode[];
  clients: PairedClientRecord[];
  failedAttempts: number;
  lockoutUntil: number | null;
}

export function pairingFilePath(): string {
  const raw = process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide';
  return path.join(raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw, 'pairing.json');
}

export function readPairingState(): PairingState {
  let text: string;
  try {
    text = fs.readFileSync(pairingFilePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { codes: [], clients: [], failedAttempts: 0, lockoutUntil: null };
    }
    throw err;
  }
  const state = JSON.parse(text) as PairingState;
  if (!Array.isArray(state.codes) || !Array.isArray(state.clients) || !Number.isInteger(state.failedAttempts)) {
    throw new Error(`Corrupt ${pairingFilePath()}`);
  }
  return state;
}

function writePairingState(state: PairingState): void {
  const file = pairingFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => T): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

export function createPairingCode({ ttlMinutes = 10, label }: { ttlMinutes?: number; label?: string } = {}) {
  return exclusive(() => {
    const state = readPairingState();
    const createdAt = Date.now();
    const expiresAt = createdAt + ttlMinutes * 60_000;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= createdAt || expiresAt > 8.64e15) {
      throw new Error('Invalid TTL in minutes');
    }
    state.codes = state.codes.filter(c => c.expiresAt > createdAt);
    let raw: string;
    do {
      raw = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
    } while (state.codes.some(c => c.codeHash === hash(raw)));
    state.codes.push({ codeHash: hash(raw), label: labelOf(label) || undefined, createdAt, expiresAt, usedAt: null });
    writePairingState(state);
    return { code: raw.slice(0, 4) + '-' + raw.slice(4), expiresAt };
  });
}

export function listPendingCodes() {
  const now = Date.now();
  return readPairingState().codes.filter(c => c.usedAt === null && c.expiresAt > now)
    .map(({ label, createdAt, expiresAt }) => ({ label, createdAt, expiresAt }));
}

export function listPairedClients() {
  return readPairingState().clients.map(({ tokenHash, ...client }) => client);
}

export function revokeClient(id: string) {
  return exclusive(() => {
    const state = readPairingState();
    const index = state.clients.findIndex(c => c.id === id);
    if (index < 0) return false;
    state.clients.splice(index, 1);
    writePairingState(state);
    return true;
  });
}

export function revokeAllClients() {
  return exclusive(() => {
    const state = readPairingState();
    const count = state.clients.length;
    state.clients = [];
    writePairingState(state);
    return count;
  });
}

export function pairingMode() {
  const mode = process.env.NIU_PAIRING_MODE;
  return mode === 'remote' || mode === 'off' ? mode : 'all';
}

const isLoopback = (address: string) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
const isLocalName = (host: string) => /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);

/**
 * True without forwarding headers, or when a proxy on this machine (the Vite dev server) reports that
 * every hop was loopback and the browser asked for localhost. A proxy appends the address it saw, so a
 * remote caller cannot remove its own from the list.
 */
function notForwarded(h: FastifyRequest['headers']) {
  const chain = h['x-forwarded-for'];
  if (chain === undefined) return !('x-forwarded-host' in h);
  return String(chain).split(',').every(hop => isLoopback(hop.trim()))
    && (!('x-forwarded-host' in h) || isLocalName(String(h['x-forwarded-host'])));
}

function requiresCredentials(req: FastifyRequest): boolean {
  const mode = pairingMode();
  if (mode === 'off') return false;
  const h = req.headers;
  const direct = isLoopback(req.socket.remoteAddress ?? '') && isLocalName(h.host ?? '')
    && !('tailscale-user-login' in h) && notForwarded(h);
  // Node's undici fetch sends sec-fetch-mode: cors on loopback CLI calls, whereas browsers send origin or sec-fetch-site.
  return !direct || (mode === 'all' && ['origin', 'sec-fetch-site'].some(name => name in h));
}

const publicPaths = new Set(['/api/health', '/api/pair/status', '/api/pair/redeem']);
const protectedPath = (url: string) => /^\/(api\/|ws\/|mcp)/.test(url);

export function isPairingRequiredForRequest(req: FastifyRequest): boolean {
  const pathname = req.url.split('?')[0];
  if (publicPaths.has(pathname)) return false;
  // Check the matched route too, since the router can decode escaped path segments.
  if (req.method === 'GET' && !protectedPath(pathname) && !protectedPath(req.routeOptions?.url ?? '')) return false;
  return requiresCredentials(req);
}

function currentClient(req: FastifyRequest, cookieOnly = false) {
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)niu_pair=([^;]+)/)?.[1];
  const bearer = cookieOnly ? undefined : req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!cookie && !bearer) return;
  const clients = readPairingState().clients;
  for (const token of [cookie, bearer]) {
    if (!token) continue;
    const digest = hash(token);
    const client = clients.find(c => c.tokenHash === digest);
    if (client) return client;
  }
}

export function hasPairedClient(req: FastifyRequest) {
  return pairingMode() !== 'off' && !!currentClient(req);
}

export function hasPairedBrowser(req: FastifyRequest) {
  return pairingMode() !== 'off' && !!currentClient(req, true);
}

export async function requirePairedBrowser(req: FastifyRequest, reply: FastifyReply) {
  if (pairingMode() === 'off') {
    return reply.code(403).send({ error: 'MCP changes require browser pairing. Enable pairing and pair this browser first.' });
  }
  if (!hasPairedBrowser(req)) {
    return reply.code(401).send({ error: 'Pair this browser to make MCP changes.', code: 'pairing_required' });
  }
}

function pairCookie(req: FastifyRequest, token: string) {
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  const secure = req.protocol === 'https' || proto === 'https';
  return `niu_pair=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? 7776000 : 0}${secure ? '; Secure' : ''}`;
}

function summary({ id, label, createdAt }: PairedClientRecord) {
  return { id, label, createdAt };
}

export function registerPairing(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (!isPairingRequiredForRequest(req)) return;
    const client = currentClient(req);
    if (!client) return reply.code(401).send({ error: 'Browser pairing required', code: 'pairing_required' });
    // Limit disk writes during bursts of polling.
    if (Date.now() - client.lastSeenAt >= 60_000) {
      await exclusive(() => {
        const state = readPairingState();
        const record = state.clients.find(c => c.id === client.id);
        if (!record) return;
        record.lastSeenAt = Date.now();
        writePairingState(state);
      });
    }
  });

  app.get('/api/pair/status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const client = currentClient(req);
    return { mode: pairingMode(), required: requiresCredentials(req), paired: !!client, client: client ? summary(client) : null };
  });

  app.post<{ Body: { code?: string; label?: string } }>('/api/pair/redeem', { bodyLimit: 4096 }, async (req, reply) =>
    exclusive(() => {
      const state = readPairingState();
      const now = Date.now();
      if (state.lockoutUntil && state.lockoutUntil > now) {
        const retryAfter = Math.ceil((state.lockoutUntil - now) / 1000);
        return reply.header('Retry-After', retryAfter).code(429).send({ error: 'Too many attempts', retryAfter });
      }
      const input = req.body?.code;
      const digest = hash(typeof input === 'string' ? input.replace(/[-\s]/g, '').toUpperCase() : '');
      const code = state.codes.find(c => c.codeHash === digest && c.usedAt === null && c.expiresAt > now);
      if (!code) {
        const failures = ++state.failedAttempts;
        state.lockoutUntil = failures >= 5 ? now + Math.min(30_000 * 2 ** (failures - 5), 900_000) : null;
        writePairingState(state);
        return reply.code(401).send({ error: 'Invalid or expired pairing code' });
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const client = {
        id: crypto.randomUUID(), tokenHash: hash(token), label: labelOf(req.body.label) || code.label || 'Browser',
        userAgent: req.headers['user-agent'] ?? '', remoteIp: req.ip, createdAt: now, lastSeenAt: now,
      };
      code.usedAt = now;
      state.clients.push(client);
      state.failedAttempts = 0;
      state.lockoutUntil = null;
      writePairingState(state);
      reply.header('Set-Cookie', pairCookie(req, token));
      return { ok: true, client: summary(client) };
    })
  );

  app.post('/api/pair/logout', async (req, reply) => {
    const client = currentClient(req);
    if (client) await revokeClient(client.id);
    reply.header('Set-Cookie', pairCookie(req, ''));
    return { ok: true };
  });
  app.get('/api/pair/clients', async () => ({ clients: listPairedClients() }));
  app.delete<{ Params: { id: string } }>('/api/pair/clients/:id', async (req, reply) => {
    if (!await revokeClient(req.params.id)) return reply.code(404).send({ error: 'Unknown client' });
    return { ok: true };
  });
}
