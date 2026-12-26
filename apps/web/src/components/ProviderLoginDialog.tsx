import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { hubFetch } from '../api';
import { getAccentTextColor, getXtermTheme, type ThemeTokens } from '../theme';
import type { ProviderEntry } from '../types';
import { XtermPane } from './LazyXtermPane';

/** Runs a provider CLI's sign-in command in a terminal. No Esc-to-close: the CLI needs that key. */
export function ProviderLoginDialog({
  provider,
  onClose,
  t,
}: {
  provider: ProviderEntry;
  onClose: () => void;
  t: ThemeTokens;
}) {
  const [login, setLogin] = useState<{ herdrId: string; command: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exited, setExited] = useState(false);
  const path = `/api/providers/${encodeURIComponent(provider.id)}/login`;
  // Guards against starting two login terminals when effects run twice in development.
  const started = useRef<Promise<{ herdrId: string; command: string }> | null>(null);

  useEffect(() => {
    let active = true;
    started.current ??= hubFetch<{ herdrId: string; command: string }>(path, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    started.current.then(
      (res) => active && setLogin(res),
      (err: unknown) => active && setError(err instanceof Error ? err.message : String(err))
    );
    return () => {
      active = false;
    };
  }, [path]);

  const close = () => {
    void (started.current ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => hubFetch(path, { method: 'DELETE' }))
      .catch(() => undefined)
      .then(onClose);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Sign in to ${provider.name}`}
        className="w-full max-w-3xl rounded-xl p-3 space-y-2"
        style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}` }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13px] font-semibold" style={{ color: t.textPrimary }}>
              Sign in to {provider.name}
            </div>
            <div className="text-[11px] font-mono truncate" style={{ color: t.textMuted }}>
              {login?.command ?? 'Starting…'}
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded niu-hover-surface"
            style={{ color: t.textSecondary }}
            aria-label="Close sign-in terminal"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[11px]" style={{ color: t.textSecondary }}>
          Follow the prompts below. If a sign-in link is printed, select it, open it in your browser, and paste the
          code back here.
        </p>

        {error ? (
          <div className="text-[12px]" style={{ color: t.red }}>
            {error}
          </div>
        ) : (
          <div className="h-80 rounded-lg overflow-hidden" style={{ backgroundColor: t.bgPty }}>
            {login && (
              <XtermPane
                wsPath={`/ws/hc/${encodeURIComponent(login.herdrId)}`}
                theme={getXtermTheme(t, { background: t.bgPty, cursor: t.blue })}
                autoFocus
                onExit={() => setExited(true)}
              />
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono" style={{ color: t.textMuted }}>
            {exited ? 'Command finished.' : ''}
          </span>
          <button
            type="button"
            onClick={close}
            className="px-3 py-1 rounded-lg text-[11px] font-semibold"
            style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
          >
            Done, re-check status
          </button>
        </div>
      </div>
    </div>
  );
}
