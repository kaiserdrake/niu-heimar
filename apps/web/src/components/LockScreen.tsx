import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck } from 'lucide-react';
import { PIN_LENGTH, PinPad, applyPinKey } from './PinPad';
import {
  blockAgents,
  readAgentsBlocked,
  pinProblem,
  refreshAuth,
  setLockKeyHandler,
  setupPin,
  unlock,
  useLock,
  verifyPin,
  type LockSnapshot,
} from '../lib/pinLock';

let host: HTMLDivElement | null = null;

function lockHost(): HTMLDivElement {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
  }
  return host;
}

/** Full-screen PIN overlay. The app stays mounted underneath, made inert so nothing there gets focus. */
export function LockScreen() {
  const lock = useLock();
  const blocked = lock.mode !== 'open';
  const [blockedAgents, setBlockedAgents] = useState(false);

  // The hub owns the block, so a reload or another browser sees the same state.
  useEffect(() => {
    if (lock.mode !== 'locked') {
      setBlockedAgents(false);
      return;
    }
    let live = true;
    const poll = () => void readAgentsBlocked().then((b) => live && b !== null && setBlockedAgents(b));
    poll();
    const id = window.setInterval(poll, 5000);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [lock.mode]);

  useLayoutEffect(() => {
    if (!blocked) return;
    const own = lockHost();
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previous?.blur();
    window.getSelection()?.removeAllRanges();

    const inerted: HTMLElement[] = [];
    const makeInert = (node: Node) => {
      if (node instanceof HTMLElement && node !== own && node.tagName !== 'SCRIPT' && !node.inert) {
        node.inert = true;
        inerted.push(node);
      }
    };
    document.body.childNodes.forEach(makeInert);
    // Portals (menus, tooltips) added while locked.
    const observer = new MutationObserver((records) =>
      records.forEach((r) => r.addedNodes.forEach(makeInert))
    );
    observer.observe(document.body, { childList: true });

    return () => {
      observer.disconnect();
      inerted.forEach((el) => (el.inert = false));
      if (previous?.isConnected) previous.focus();
    };
  }, [blocked]);

  if (!blocked) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={lock.mode === 'setup' ? 'Set a PIN' : 'Screen locked'}
      className="fixed inset-0 flex overflow-y-auto p-4"
      style={{
        zIndex: 2147483000,
        backgroundColor: 'var(--niu-bg-main)',
        color: 'var(--niu-text-primary)',
      }}
    >
      <div className="m-auto flex flex-col items-center gap-4 text-center max-w-xs">
        {lock.mode === 'setup' ? <SetPinForm /> : <UnlockForm lock={lock} />}
      </div>
      <StopLogo active={blockedAgents} onBlocked={() => setBlockedAgents(true)} locked={lock.mode === 'locked'} />
    </div>,
    lockHost()
  );
}

/**
 * The logo. Pressing it stops every agent and blocks new ones until the screen is unlocked; the logo is
 * shown inverted while that block is active.
 */
function StopLogo({ active, locked, onBlocked }: { active: boolean; locked: boolean; onBlocked: () => void }) {
  const [busy, setBusy] = useState(false);
  const logo = (
    <img
      src="/icon-96x96.png"
      alt=""
      className="w-12 h-12 transition-[filter] duration-200"
      style={{ filter: active ? 'invert(1)' : undefined }}
    />
  );
  if (!locked) return <div className="fixed bottom-4 right-4 pointer-events-none">{logo}</div>;

  const label = active ? 'Agents stopped and blocked' : 'Stop and block all agents';
  return (
    <div className="group fixed bottom-4 right-4">
      <button
        type="button"
        disabled={busy || active}
        aria-pressed={active}
        aria-label={label}
        onClick={async () => {
          setBusy(true);
          const ok = await blockAgents();
          setBusy(false);
          if (ok) onBlocked();
        }}
        className="block rounded-xl niu-hover-surface disabled:cursor-default"
      >
        {logo}
      </button>
      <div
        role="tooltip"
        className="pointer-events-none absolute bottom-full right-0 mb-2 w-56 rounded-lg px-3 py-2 text-left text-[11px] leading-relaxed shadow-lg opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        style={{
          backgroundColor: 'var(--niu-bg-elevated)',
          color: 'var(--niu-text-primary)',
          border: '1px solid var(--niu-text-muted)',
        }}
      >
        <div className="font-semibold">{label}</div>
        <div style={{ color: 'var(--niu-text-muted)' }}>
          {active
            ? 'No agent can start or receive input. Unlock to resume.'
            : 'Kills every running agent and blocks new ones until you unlock.'}
        </div>
      </div>
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <div role="alert" className="min-h-10 text-xs leading-relaxed" style={{ color: 'var(--niu-red)' }}>
      {text}
    </div>
  );
}

const hint = { color: 'var(--niu-text-muted)' };

function UnlockForm({ lock }: { lock: LockSnapshot }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Set from a 429 so the countdown shows even before auth state is re-read. */
  const [retryUntil, setRetryUntil] = useState(0);
  const [now, setNow] = useState(Date.now());

  const hardLocked = Boolean(lock.auth?.hardLocked);
  const until = Math.max(retryUntil, lock.auth?.lockoutUntil ?? 0);
  const waitSeconds = Math.max(0, Math.ceil((until - now) / 1000));
  const disabled = busy || hardLocked || waitSeconds > 0;

  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [until]);

  // `npm run pin -- unlock|reset` on the host takes effect without a reload.
  const waiting = hardLocked || waitSeconds > 0 || !lock.auth;
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => void refreshAuth(), 5000);
    return () => window.clearInterval(id);
  }, [waiting]);

  const submit = async (value: string) => {
    setBusy(true);
    setError('');
    const res = await verifyPin(value);
    setBusy(false);
    setPin('');
    if (res.ok) {
      unlock();
      return;
    }
    if (res.status === 401) {
      setError(
        res.attemptsLeft === undefined
          ? 'Incorrect PIN.'
          : `Incorrect PIN. ${res.attemptsLeft} attempt${res.attemptsLeft === 1 ? '' : 's'} left before the PIN is locked.`
      );
    } else if (res.status !== 429 && res.status !== 423) {
      setError(res.error);
    }
    if (res.retryAfter) setRetryUntil(Date.now() + res.retryAfter * 1000);
    void refreshAuth();
  };

  const change = (next: string) => {
    if (disabled) return;
    setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  };

  useKeys((e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const next = e.key === 'Escape' ? '' : applyPinKey(pin, e.key);
    if (next === null) return;
    e.preventDefault();
    change(next);
  });

  return (
    <>
      <h1 className="text-base font-semibold">Screen locked</h1>
      <p className="text-xs" style={hint}>
        Enter your PIN. Agents and terminals keep running.
      </p>
      <PinPad value={pin} onChange={change} disabled={disabled} />
      {busy ? (
        <div role="status" className="min-h-10 text-xs leading-relaxed" style={hint}>
          Unlocking…
        </div>
      ) : (
        <Message
          text={
            hardLocked
              ? 'Too many wrong attempts. Run `npm run pin -- unlock` (or `reset`) on the host.'
              : waitSeconds > 0
                ? `Too many wrong attempts. Try again in ${waitSeconds}s.`
                : error || (!lock.auth && lock.error ? `Cannot reach the hub (${lock.error}). Retrying…` : '')
          }
        />
      )}
      <p className="text-[11px]" style={hint}>
        Forgot your PIN? Run <code>npm run pin -- reset</code> on the host.
      </p>
    </>
  );
}

function SetPinForm() {
  const [first, setFirst] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const complete = async (value: string) => {
    setPin('');
    if (first === null) {
      const problem = pinProblem(value);
      setError(problem ?? '');
      if (!problem) setFirst(value);
      return;
    }
    if (value !== first) {
      setFirst(null);
      setError('The PINs did not match. Start again.');
      return;
    }
    setBusy(true);
    const res = await setupPin(value);
    setBusy(false);
    if (res.ok) {
      unlock();
      return;
    }
    setFirst(null);
    setError(res.error);
    // 409: a PIN was set elsewhere in the meantime; this switches to the unlock screen.
    void refreshAuth();
  };

  const change = (next: string) => {
    if (busy) return;
    setError('');
    setPin(next);
    if (next.length === PIN_LENGTH) void complete(next);
  };

  useKeys((e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.key === 'Escape') {
      setFirst(null);
      setPin('');
      return;
    }
    const next = applyPinKey(pin, e.key);
    if (next === null) return;
    e.preventDefault();
    change(next);
  });

  return (
    <>
      <ShieldCheck className="w-8 h-8" style={{ color: 'var(--niu-focus-ring)' }} />
      <h1 className="text-base font-semibold">{first === null ? 'Set a PIN' : 'Confirm your PIN'}</h1>
      <p className="text-xs" style={hint}>
        A 4-digit PIN locks this screen after inactivity. It is required before you continue.
      </p>
      <PinPad value={pin} onChange={change} disabled={busy} />
      <Message text={error} />
    </>
  );
}

function useKeys(handler: (e: KeyboardEvent) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  const stable = useCallback((e: KeyboardEvent) => ref.current(e), []);
  useEffect(() => {
    setLockKeyHandler(stable);
    return () => setLockKeyHandler(null);
  }, [stable]);
}
