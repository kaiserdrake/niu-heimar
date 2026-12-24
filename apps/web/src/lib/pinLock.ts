/**
 * PIN screen lock (screen lock only: the API and websockets are never gated).
 *
 * State lives in a module store so the key guard can be installed at import time, before any app
 * listener. Listeners on `window` in the capture phase run in registration order, so
 * `stopImmediatePropagation` here keeps every app shortcut silent while locked.
 */
import { useSyncExternalStore } from 'react';
import { getPairingState } from './pairing';

export interface AuthState {
  pinSet: boolean;
  lockoutUntil: number | null;
  hardLocked: boolean;
  idleMinutes: number;
}

export type LockMode = 'open' | 'locked' | 'setup';

export interface LockSnapshot {
  mode: LockMode;
  auth: AuthState | null;
  /** Why /api/auth/state could not be loaded, if the last attempt failed. */
  error: string | null;
}

const K_LOCKED = 'niu:lock:locked';
const K_LAST = 'niu:lock:lastActivity';
const K_IDLE = 'niu:lock:idleMinutes';
/** Session cookie (no expiry): gone after the browser closes, so a newly opened browser starts locked. */
const AWAKE_COOKIE = `niu_awake_${window.location.port || 'default'}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable: the lock still works for this tab
  }
}

let auth: AuthState | null = null;
let authError: string | null = null;

function idleMs(): number {
  const minutes = auth?.idleMinutes ?? Number(read(K_IDLE));
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 30) * 60_000;
}

function isIdleExpired(): boolean {
  const last = Number(read(K_LAST));
  return !last || Date.now() - last >= idleMs();
}

let locked =
  read(K_LOCKED) !== '0' || !document.cookie.split('; ').includes(`${AWAKE_COOKIE}=1`) || isIdleExpired();

function computeMode(): LockMode {
  if (auth && !auth.pinSet) return 'setup';
  return locked ? 'locked' : 'open';
}

let snapshot: LockSnapshot = { mode: computeMode(), auth, error: authError };
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = { mode: computeMode(), auth, error: authError };
  listeners.forEach((l) => l());
}

export function subscribeLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True unless the screen is locked or waiting for a first PIN. */
export const isUnlocked = (): boolean => snapshot.mode === 'open';

export function useLock(): LockSnapshot {
  return useSyncExternalStore(subscribeLock, () => snapshot);
}

export async function refreshAuth(): Promise<void> {
  if (getPairingState().status !== 'paired') return;
  try {
    const res = await fetch('/api/auth/state', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const next = (await res.json()) as AuthState;
    if (typeof next?.pinSet !== 'boolean') throw new Error('Unexpected response');
    auth = next;
    authError = null;
    write(K_IDLE, String(next.idleMinutes));
  } catch (err) {
    authError = err instanceof Error ? err.message : String(err);
  }
  emit();
}

/** "Stop and block": the hub kills every agent terminal and refuses new ones until the screen is unlocked. */
function agentsCall(method: 'GET' | 'POST' | 'DELETE'): Promise<boolean | null> {
  return fetch('/api/lock/agents-blocked', { method, cache: 'no-store' })
    .then(async (res) => (res.ok ? Boolean(((await res.json()) as { blocked?: boolean }).blocked) : null))
    .catch(() => null);
}

export const readAgentsBlocked = () => agentsCall('GET');
export const blockAgents = () => agentsCall('POST');

export function lockNow(): void {
  if (locked || computeMode() === 'setup') return;
  locked = true;
  write(K_LOCKED, '1');
  emit();
  void refreshAuth();
}

/** Call after the hub has accepted the PIN (verify or first-time setup). */
export function unlock(): void {
  void agentsCall('DELETE');
  write(K_LAST, String(Date.now()));
  write(K_LOCKED, '0');
  document.cookie = `${AWAKE_COOKIE}=1; path=/; SameSite=Strict`;
  locked = false;
  if (auth) auth = { ...auth, pinSet: true, lockoutUntil: null, hardLocked: false };
  emit();
}

type ApiResult =
  | { ok: true }
  | {
      ok: false;
      status: number;
      error: string;
      attemptsLeft?: number;
      retryAfter?: number;
      hardLocked?: boolean;
    };

async function postAuth(path: string, body: unknown): Promise<ApiResult> {
  try {
    const res = await fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      attemptsLeft?: number;
      retryAfter?: number;
      hardLocked?: boolean;
    };
    return { ...data, ok: false, status: res.status, error: data.error || `HTTP ${res.status}` };
  } catch {
    return { ok: false, status: 0, error: 'Cannot reach the hub' };
  }
}

export const verifyPin = (pin: string) => postAuth('verify', { pin });
export const setupPin = (pin: string) => postAuth('setup', { pin });
export const changePin = (currentPin: string, newPin: string) => postAuth('pin', { currentPin, newPin });

/** Returns why a new PIN is not acceptable, or null. The hub enforces the same rules. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4}$/.test(pin)) return 'PIN must be exactly 4 digits.';
  if (/^(\d)\1{3}$/.test(pin)) return 'All four digits are the same. Choose another PIN.';
  const steps = [1, 2, 3].map((i) => Number(pin[i]) - Number(pin[i - 1]));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) {
    return 'Straight runs such as 1234 are not allowed.';
  }
  return null;
}

let keyHandler: ((e: KeyboardEvent) => void) | null = null;

/** The lock screen receives keys through the guard, since propagation is stopped while locked. */
export function setLockKeyHandler(handler: ((e: KeyboardEvent) => void) | null): void {
  keyHandler = handler;
}

let lastWrite = 0;

/** Records user input. Returns true if the input arrived after the idle limit and locked the screen. */
function activity(): boolean {
  if (computeMode() !== 'open') return false;
  // Check before recording: timers don't run while a machine sleeps.
  if (isIdleExpired()) {
    lockNow();
    return true;
  }
  const now = Date.now();
  if (now - lastWrite > 2000) {
    lastWrite = now;
    write(K_LAST, String(now));
  }
  return false;
}

/** Input that the page cannot see, i.e. inside a plugin frame. Counts against the idle lock. */
export function noteActivity(): void {
  activity();
}

function installGuards(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (getPairingState().status !== 'paired') return;
      if (computeMode() !== 'open') {
        e.stopImmediatePropagation();
        keyHandler?.(e);
        return;
      }
      const lockShortcut = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyL';
      // A key event made by script (e.g. a shortcut passed on from a plugin frame) is not activity.
      if (lockShortcut || (e.isTrusted && activity())) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (lockShortcut) lockNow();
      }
    },
    true
  );

  for (const type of ['keyup', 'keypress', 'paste', 'copy', 'cut', 'dragover', 'drop']) {
    window.addEventListener(
      type,
      (e) => {
        if (getPairingState().status !== 'paired') return;
        if (computeMode() === 'open') return;
        e.stopImmediatePropagation();
        if (type !== 'keyup' && type !== 'keypress') e.preventDefault();
      },
      true
    );
  }

  for (const type of ['pointerdown', 'touchstart', 'wheel']) {
    window.addEventListener(
      type,
      (e) => {
        if (getPairingState().status !== 'paired') return;
        if (activity()) e.stopImmediatePropagation();
      },
      { capture: true, passive: true }
    );
  }

  const checkIdle = () => {
    if (computeMode() === 'open' && isIdleExpired()) lockNow();
  };
  window.setInterval(() => {
    checkIdle();
    // Until the hub answers we don't know whether a PIN exists.
    if (!auth) void refreshAuth();
  }, 10_000);
  document.addEventListener('visibilitychange', checkIdle);

  window.addEventListener('storage', (e) => {
    if (e.key !== K_LOCKED && e.key !== null) return;
    // Another tab locked or unlocked (or storage was cleared, which locks).
    locked = read(K_LOCKED) !== '0';
    emit();
    void refreshAuth();
  });
}

installGuards();
void refreshAuth();
