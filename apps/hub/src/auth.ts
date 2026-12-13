/**
 * PIN screen lock. This only protects an unattended screen: nothing else in the
 * Hub is gated by it. State lives in `$NIU_STATE_DIR/auth.json` and is re-read on
 * every call so `npm run pin` takes effect without a restart.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyReply } from 'fastify';

const scrypt = promisify(crypto.scrypt) as (pin: string, salt: Buffer, len: number) => Promise<Buffer>;

export const BACKOFF_AFTER = 5;
export const HARD_LOCK_AFTER = 20;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 15 * 60_000;
const KEY_BYTES = 32;

export interface AuthState {
  hash: string;
  salt: string;
  failedAttempts: number;
  lockoutUntil: number | null;
  hardLocked: boolean;
}

export function authFilePath(): string {
  const raw = process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide';
  return path.join(raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw, 'auth.json');
}

export function idleMinutes(): number {
  const n = Number(process.env.NIU_IDLE_LOCK_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

/** Returns why `pin` is unacceptable as a new PIN, or null. */
export function pinError(pin: unknown): string | null {
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) return 'PIN must be exactly 4 digits';
  const steps = [1, 2, 3].map((i) => Number(pin[i]) - Number(pin[i - 1]));
  if ([0, 1, -1].some((d) => steps.every((s) => s === d))) {
    return 'PIN is too easy to guess (repeated or sequential digits)';
  }
  return null;
}

/** Null when no PIN is set. A corrupt file throws rather than reading as "unset". */
export function readAuthState(): AuthState | null {
  let text: string;
  try {
    text = fs.readFileSync(authFilePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const s = JSON.parse(text) as AuthState;
  if (!s.hash || !s.salt) throw new Error(`Corrupt ${authFilePath()}; run \`npm run pin -- reset\``);
  return s;
}

function writeAuthState(state: AuthState): void {
  const file = authFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export async function setPin(pin: string): Promise<void> {
  const invalid = pinError(pin);
  if (invalid) throw new Error(invalid);
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pin, salt, KEY_BYTES);
  writeAuthState({
    hash: hash.toString('base64'),
    salt: salt.toString('base64'),
    failedAttempts: 0,
    lockoutUntil: null,
    hardLocked: false,
  });
}

export function unlockPin(): boolean {
  const state = readAuthState();
  if (!state) return false;
  writeAuthState({ ...state, failedAttempts: 0, lockoutUntil: null, hardLocked: false });
  return true;
}

export function resetPin(): void {
  fs.rmSync(authFilePath(), { force: true });
}

export interface AuthReply {
  status: number;
  body: Record<string, unknown>;
}

const hardLockedReply: AuthReply = {
  status: 423,
  body: { error: 'PIN is locked. Run `npm run pin -- unlock` on the host.', hardLocked: true },
};

/** Checks a PIN and applies the failure counter, backoff and hard lock. Null means correct. */
async function checkPin(pin: unknown): Promise<AuthReply | null> {
  const state = readAuthState();
  if (!state) return { status: 409, body: { error: 'No PIN set' } };
  if (state.hardLocked) return hardLockedReply;
  const now = Date.now();
  if (state.lockoutUntil && state.lockoutUntil > now) {
    const retryAfter = Math.ceil((state.lockoutUntil - now) / 1000);
    return { status: 429, body: { error: 'Too many attempts', retryAfter } };
  }

  const expected = Buffer.from(state.hash, 'base64');
  const actual = await scrypt(typeof pin === 'string' ? pin : '', Buffer.from(state.salt, 'base64'), expected.length);
  if (crypto.timingSafeEqual(actual, expected)) {
    writeAuthState({ ...state, failedAttempts: 0, lockoutUntil: null });
    return null;
  }

  const failedAttempts = state.failedAttempts + 1;
  const hardLocked = failedAttempts >= HARD_LOCK_AFTER;
  const lockoutUntil =
    !hardLocked && failedAttempts >= BACKOFF_AFTER
      ? Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** (failedAttempts - BACKOFF_AFTER), BACKOFF_CAP_MS)
      : null;
  writeAuthState({ ...state, failedAttempts, lockoutUntil, hardLocked });
  if (hardLocked) return hardLockedReply;
  return { status: 401, body: { error: 'Wrong PIN', attemptsLeft: HARD_LOCK_AFTER - failedAttempts } };
}

// Serialises read-check-write so parallel guesses cannot share one attempt count.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

export function registerAuthRoutes(app: FastifyInstance): void {
  const send = (reply: FastifyReply, r: AuthReply) => reply.code(r.status).send(r.body);

  app.get('/api/auth/state', async () => {
    const state = readAuthState();
    return {
      pinSet: Boolean(state),
      lockoutUntil: state?.lockoutUntil && state.lockoutUntil > Date.now() ? state.lockoutUntil : null,
      hardLocked: Boolean(state?.hardLocked),
      idleMinutes: idleMinutes(),
    };
  });

  app.post<{ Body: { pin?: string } }>('/api/auth/setup', async (req, reply) =>
    send(
      reply,
      await exclusive(async (): Promise<AuthReply> => {
        if (readAuthState()) return { status: 409, body: { error: 'PIN already set' } };
        const invalid = pinError(req.body?.pin);
        if (invalid) return { status: 400, body: { error: invalid } };
        await setPin(req.body.pin as string);
        return { status: 201, body: { ok: true } };
      })
    )
  );

  app.post<{ Body: { pin?: string } }>('/api/auth/verify', async (req, reply) =>
    send(reply, await exclusive(async () => (await checkPin(req.body?.pin)) ?? { status: 200, body: { ok: true } }))
  );

  app.post<{ Body: { currentPin?: string; newPin?: string } }>('/api/auth/pin', async (req, reply) =>
    send(
      reply,
      await exclusive(async (): Promise<AuthReply> => {
        const invalid = pinError(req.body?.newPin);
        if (invalid) return { status: 400, body: { error: invalid } };
        const failed = await checkPin(req.body?.currentPin);
        if (failed) return failed;
        await setPin(req.body.newPin as string);
        return { status: 200, body: { ok: true } };
      })
    )
  );
}
