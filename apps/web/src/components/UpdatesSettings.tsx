import { useEffect, useState } from 'react';
import { AlertCircle, Download, RefreshCw } from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { DepStatusItem } from '../types';

interface UpdatesSettingsProps {
  active: boolean;
  t: ThemeTokens;
  onNotify: (message: string) => void;
}

export function UpdatesSettings({ active, t, onNotify }: UpdatesSettingsProps) {
  const [depsStatus, setDepsStatus] = useState<DepStatusItem[]>([]);
  const [depsBusy, setDepsBusy] = useState<string | null>(null);
  const [depsLog, setDepsLog] = useState('');
  const [depsError, setDepsError] = useState<string | null>(null);

  const loadDepsStatus = async () => {
    try {
      const res = await hubFetch<{ dependencies: DepStatusItem[] }>('/api/deps/status');
      setDepsStatus(res.dependencies);
      setDepsError(null);
    } catch (err: unknown) {
      setDepsError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (active && !depsBusy) {
      void loadDepsStatus();
    }
  }, [active, depsBusy]);

  const runDepsMutation = async (
    busyKey: string,
    initialLog: string,
    url: string,
    body: Record<string, unknown>,
    successMsg: (ok: boolean) => string
  ) => {
    setDepsBusy(busyKey);
    setDepsError(null);
    setDepsLog(initialLog);
    try {
      const res = await hubFetch<{ ok: boolean; output: string }>(url, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setDepsLog(res.output);
      onNotify(successMsg(res.ok));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setDepsError(msg);
      setDepsLog((prev) => `${prev}\nError: ${msg}`);
      onNotify(`Operation failed: ${msg}`);
    } finally {
      setDepsBusy(null);
    }
  };

  return (
    <div hidden={!active} className="space-y-6 max-w-3xl">
      <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
        Updates
      </h2>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: t.textMuted }}>
              Dependencies &amp; Self-Update (config/dependencies.json)
            </div>
            <div className="text-[11px]" style={{ color: t.textSecondary }}>
              Manifest-driven installer kept up to date by niu-heimar agents across deployments.
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={Boolean(depsBusy)}
              onClick={() => void loadDepsStatus()}
              className="px-2.5 py-1 rounded-lg text-xs flex items-center gap-1 disabled:opacity-50"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.cyan }}
            >
              <RefreshCw className={`w-3 h-3 ${depsBusy ? 'animate-spin' : ''}`} /> Recheck
            </button>
            <button
              type="button"
              disabled={Boolean(depsBusy)}
              onClick={() =>
                void runDepsMutation(
                  'all',
                  'Installing missing required dependencies...',
                  '/api/deps/install',
                  { upgrade: false, includeOptional: false },
                  (ok) => (ok ? 'Dependencies installed' : 'Install finished with warnings')
                )
              }
              className="px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-50"
              style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
            >
              Install Missing
            </button>
            <button
              type="button"
              disabled={Boolean(depsBusy)}
              onClick={() =>
                void runDepsMutation(
                  'self-update',
                  'Running self-update (git pull + deps + npm install + build)...',
                  '/api/deps/self-update',
                  {},
                  (ok) => (ok ? 'Self-update complete' : 'Self-update reported issues')
                )
              }
              className="px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
              style={{ backgroundColor: t.blue, color: '#fff' }}
            >
              <Download className="w-3 h-3" /> Self-Update
            </button>
          </div>
        </div>

        {depsError && (
          <div
            role="alert"
            className="rounded-xl p-2.5 text-xs flex items-start gap-2"
            style={{ backgroundColor: `${t.red}18`, border: `1px solid ${t.red}55`, color: t.red }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{depsError}</span>
          </div>
        )}

        <div className="space-y-1.5">
          {depsStatus.map((dep) => (
            <div
              key={dep.id}
              className="rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap text-xs"
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold" style={{ color: t.textPrimary }}>
                    {dep.name}
                  </span>
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: dep.installed ? `${t.green}20` : dep.required ? `${t.red}20` : `${t.yellow}20`,
                      color: dep.installed ? t.green : dep.required ? t.red : t.yellow,
                    }}
                  >
                    {dep.installed ? 'installed' : dep.required ? 'missing (required)' : 'optional'}
                  </span>
                  {dep.authOk === false && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}>
                      auth needed
                    </span>
                  )}
                </div>
                <div className="text-[11px] truncate mt-0.5" style={{ color: t.textSecondary }}>
                  {dep.version}
                  {dep.authHint && (!dep.installed || dep.authOk === false) ? ` · ${dep.authHint}` : ''}
                </div>
              </div>
              {(dep.canInstall || dep.canUpdate) && (
                <button
                  type="button"
                  disabled={Boolean(depsBusy)}
                  onClick={() =>
                    void runDepsMutation(
                      dep.id,
                      `${dep.installed ? 'Updating' : 'Installing'} ${dep.id}...`,
                      '/api/deps/install',
                      { id: dep.id, upgrade: dep.installed },
                      (ok) => `${dep.id}: ${ok ? 'done' : 'failed'}`
                    )
                  }
                  className="px-2.5 py-1 rounded text-[11px] shrink-0 disabled:opacity-40"
                  style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.cyan }}
                >
                  {depsBusy === dep.id ? 'Running...' : dep.installed ? 'Update' : 'Install'}
                </button>
              )}
            </div>
          ))}
        </div>

        {depsLog && (
          <pre
            className="rounded-xl p-3 text-[11px] max-h-48 overflow-auto whitespace-pre-wrap"
            style={{ backgroundColor: t.bgPty, border: `1px solid ${t.borderSubtle}`, color: t.textSecondary }}
          >
            {depsLog}
          </pre>
        )}
      </div>
    </div>
  );
}
