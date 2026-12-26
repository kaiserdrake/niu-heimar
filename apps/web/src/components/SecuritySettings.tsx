import { useState, type FormEvent } from 'react';
import { Lock } from 'lucide-react';
import { changePin, lockNow, pinProblem, refreshAuth, useLock } from '../lib/pinLock';
import { getAccentTextColor, type ThemeTokens } from '../theme';

/** Settings > Security: change the screen-lock PIN. */
export function SecuritySettings({ t }: { t: ThemeTokens }) {
  const idleMinutes = useLock().auth?.idleMinutes ?? 30;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const fields = [
    { label: 'Current PIN', value: current, set: setCurrent },
    { label: 'New PIN', value: next, set: setNext },
    { label: 'Confirm new PIN', value: confirm, set: setConfirm },
  ];
  const complete = fields.every((f) => f.value.length === 4);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !complete) return;
    const problem = pinProblem(next) ?? (next !== confirm ? 'The new PINs do not match.' : null);
    if (problem) {
      setResult({ ok: false, text: problem });
      return;
    }
    setBusy(true);
    const res = await changePin(current, next);
    setBusy(false);
    setCurrent('');
    if (res.ok) {
      setNext('');
      setConfirm('');
      setResult({ ok: true, text: 'PIN changed.' });
      return;
    }
    setResult({
      ok: false,
      text:
        res.status === 401
          ? 'Current PIN is incorrect.'
          : res.status === 429
            ? `Too many wrong attempts. Try again in ${res.retryAfter ?? 30}s.`
            : res.status === 423
              ? 'PIN is locked. Run `npm run pin -- unlock` on the host.'
              : res.error,
    });
    void refreshAuth();
  };

  return (
    <div className="space-y-4 max-w-2xl">
      <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
        Security
      </h2>
      <div
        className="rounded-2xl p-4 space-y-3 text-xs"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
      >
        <div style={{ color: t.textSecondary }}>
          The screen locks after {idleMinutes} minutes without input, or with Ctrl/Cmd+Shift+L. The PIN
          protects an unattended screen only; it does not gate the hub API.
        </div>
        <button
          type="button"
          onClick={lockNow}
          className="px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 font-semibold"
          style={{ backgroundColor: `${t.blue}22`, color: t.blue }}
        >
          <Lock className="w-3.5 h-3.5" /> Lock now
        </button>
      </div>
      <form
        onSubmit={(e) => void submit(e)}
        className="rounded-2xl p-4 space-y-3 text-xs"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
      >
        <div className="font-semibold" style={{ color: t.textPrimary }}>
          Change PIN
        </div>
        {fields.map((f) => (
          <label key={f.label} className="flex items-center justify-between gap-3 max-w-xs">
            <span style={{ color: t.textSecondary }}>{f.label}</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={f.value}
              onChange={(e) => {
                setResult(null);
                f.set(e.target.value.replace(/\D/g, ''));
              }}
              className="w-24 rounded-lg px-2.5 py-1.5 font-mono tracking-widest"
              style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
            />
          </label>
        ))}
        {result && (
          <div role="alert" style={{ color: result.ok ? t.green : t.red }}>
            {result.text}
          </div>
        )}
        <button
          type="submit"
          disabled={busy || !complete}
          className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-40"
          style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
        >
          Change PIN
        </button>
        <div style={{ color: t.textMuted }}>
          Forgot it? Run <code>npm run pin -- reset</code> on the host.
        </div>
      </form>
    </div>
  );
}
