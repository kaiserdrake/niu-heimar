import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { redeemPairingCode, refreshPairing, usePairing } from '../lib/pairing';
import { refreshAuth } from '../lib/pinLock';

function formatPairingCode(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

export function PairingGate({ children }: { children: ReactNode }) {
  const pairing = usePairing();

  useEffect(() => {
    if (pairing.status === 'paired') void refreshAuth();
  }, [pairing.status]);

  if (pairing.status === 'paired') {
    return <>{children}</>;
  }

  if (pairing.status === 'loading') {
    return (
      <div
        role="status"
        className="fixed inset-0 flex items-center justify-center p-4"
        style={{
          backgroundColor: 'var(--niu-bg-main)',
          color: 'var(--niu-text-muted)',
        }}
      >
        <span className="text-xs">Checking browser pairing…</span>
      </div>
    );
  }

  if (pairing.status === 'error') {
    return (
      <div
        className="fixed inset-0 flex overflow-y-auto p-4"
        style={{
          backgroundColor: 'var(--niu-bg-main)',
          color: 'var(--niu-text-primary)',
        }}
      >
        <div
          className="m-auto w-full max-w-xs rounded-xl p-6 flex flex-col items-center gap-4 text-center shadow-lg"
          style={{
            backgroundColor: 'var(--niu-bg-elevated)',
            border: '1px solid var(--niu-border)',
          }}
        >
          <KeyRound className="w-8 h-8" style={{ color: 'var(--niu-red)' }} />
          <div className="space-y-1">
            <h1 className="text-base font-semibold">Cannot reach the hub</h1>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--niu-text-muted)' }}>
              {pairing.error || 'Failed to check browser pairing status.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshPairing()}
            className="w-full rounded-lg px-4 py-2 text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer"
            style={{
              backgroundColor: 'var(--niu-focus-ring)',
              color: 'var(--niu-on-accent)',
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return <PairingForm initialError={pairing.error} initialRetryAfter={pairing.retryAfter} />;
}

function PairingForm({
  initialError,
  initialRetryAfter,
}: {
  initialError: string | null;
  initialRetryAfter: number | null;
}) {
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? '');
  const [retryUntil, setRetryUntil] = useState(() =>
    initialRetryAfter ? Date.now() + initialRetryAfter * 1000 : 0
  );
  const [now, setNow] = useState(Date.now());

  const waitSeconds = Math.max(0, Math.ceil((retryUntil - now) / 1000));
  const cleanLength = code.replace(/[^A-Z0-9]/g, '').length;
  const disabled = busy || waitSeconds > 0;

  useEffect(() => {
    setNow(Date.now());
    if (retryUntil <= Date.now()) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [retryUntil]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (disabled || cleanLength < 8) return;

    setBusy(true);
    setError('');
    const res = await redeemPairingCode(code, label);
    setBusy(false);

    if (!res.ok) {
      setError(res.error || 'Pairing failed.');
      if (res.retryAfter) {
        setRetryUntil(Date.now() + res.retryAfter * 1000);
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pair this browser"
      className="fixed inset-0 flex overflow-y-auto p-4"
      style={{
        backgroundColor: 'var(--niu-bg-main)',
        color: 'var(--niu-text-primary)',
      }}
    >
      <div
        className="m-auto w-full max-w-sm rounded-xl p-6 flex flex-col items-center gap-4 text-center shadow-lg"
        style={{
          backgroundColor: 'var(--niu-bg-elevated)',
          border: '1px solid var(--niu-border)',
        }}
      >
        <KeyRound className="w-8 h-8" style={{ color: 'var(--niu-focus-ring)' }} />
        <div className="space-y-1">
          <h1 className="text-base font-semibold">Pair this browser</h1>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--niu-text-muted)' }}>
            Enter a one-time pairing code generated on the host to authorize this browser.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-3 text-left">
          <label className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium" style={{ color: 'var(--niu-text-muted)' }}>
              Pairing code
            </span>
            <input
              type="text"
              value={code}
              onChange={(e) => {
                setCode(formatPairingCode(e.target.value));
                if (error) setError('');
              }}
              placeholder="XXXX-XXXX"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              disabled={disabled}
              className="w-full rounded-lg px-3 py-2.5 text-center font-mono text-base tracking-widest disabled:opacity-50"
              style={{
                backgroundColor: 'var(--niu-bg-main)',
                color: 'var(--niu-text-primary)',
                border: '1px solid var(--niu-border)',
              }}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium" style={{ color: 'var(--niu-text-muted)' }}>
              Device label <span style={{ opacity: 0.7 }}>(optional)</span>
            </span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="MacBook Pro"
              maxLength={64}
              disabled={disabled}
              className="w-full rounded-lg px-3 py-2 text-xs disabled:opacity-50"
              style={{
                backgroundColor: 'var(--niu-bg-main)',
                color: 'var(--niu-text-primary)',
                border: '1px solid var(--niu-border)',
              }}
            />
          </label>

          <button
            type="submit"
            disabled={disabled || cleanLength < 8}
            className="mt-1 w-full rounded-lg px-4 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: 'var(--niu-focus-ring)',
              color: 'var(--niu-on-accent)',
            }}
          >
            {busy ? 'Pairing…' : 'Pair browser'}
          </button>
        </form>

        <div role="alert" className="min-h-5 text-xs leading-relaxed" style={{ color: 'var(--niu-red)' }}>
          {waitSeconds > 0
            ? `${error ? `${error.replace(/\.$/, '')}. ` : 'Too many attempts. '}Try again in ${waitSeconds}s.`
            : error}
        </div>

        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--niu-text-muted)' }}>
          Generate a code on the host by running <code>npm run pair</code>.
        </p>
      </div>
    </div>
  );
}
