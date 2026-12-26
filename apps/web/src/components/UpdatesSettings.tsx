import { useEffect, useSyncExternalStore } from 'react';
import { AlertCircle, Download, RefreshCw } from 'lucide-react';
import { hubFetch } from '../api';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import { createUpdatesStore, updateActions } from '../lib/updates';

const store = createUpdatesStore(hubFetch);

const HEADER_BUTTON =
  'h-7 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50';

interface UpdatesSettingsProps {
  active: boolean;
  t: ThemeTokens;
  onRunInTerminal: (command: string) => void;
  onNotify: (message: string) => void;
}

export function UpdatesSettings({ active, t, onNotify, onRunInTerminal }: UpdatesSettingsProps) {
  const { status, busy: depsBusy, log: depsLog, error, loadError, progress, checking } =
    useSyncExternalStore(store.subscribe, store.getSnapshot);
  const depsError = [error, loadError].filter(Boolean).join(' · ');
  const actions = updateActions(status);
  const unknown = status?.selfUpdateAvailable == null;

  useEffect(() => {
    if (active) void store.refresh();
  }, [active]);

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
              disabled={Boolean(depsBusy) || checking}
              onClick={() => void store.refresh()}
              className={HEADER_BUTTON}
              style={{ backgroundColor: t.bgChrome, border: `1px solid ${t.border}`, color: t.cyan }}
            >
              <RefreshCw className={`w-3 h-3 ${depsBusy || checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking...' : 'Recheck'}
            </button>
            {actions.installMissing && (
              <button
                type="button"
                disabled={Boolean(depsBusy)}
                onClick={() => void store.run('missing', onNotify, onRunInTerminal)}
                className={HEADER_BUTTON}
                style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
              >
                Install Missing
              </button>
            )}
            {actions.updates.length > 0 && (
              <button
                type="button"
                disabled={Boolean(depsBusy)}
                onClick={() => void store.run('updates', onNotify, onRunInTerminal)}
                className={HEADER_BUTTON}
                style={{ backgroundColor: `${t.green}24`, color: t.green, border: `1px solid ${t.green}55` }}
              >
                Update All
              </button>
            )}
            {actions.selfUpdate && (
              <button
                type="button"
                disabled={Boolean(depsBusy)}
                onClick={() => void store.run('self', onNotify)}
                className={HEADER_BUTTON}
                title={unknown ? 'Could not determine whether upstream has new commits'
                  : status?.checkoutDirty ? 'Local edits will cause self-update to skip git pull' : undefined}
                style={unknown ? { backgroundColor: t.bgChrome, color: t.textSecondary, border: `1px solid ${t.border}` }
                  : { backgroundColor: t.blue, color: getAccentTextColor(t), border: `1px solid ${t.blue}` }}
              >
                <Download className="w-3 h-3" /> Self-Update
              </button>
            )}
          </div>
        </div>

        {progress && <div role="status" className="text-xs" style={{ color: t.cyan }}>{progress}</div>}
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
          {status?.dependencies.map((dep) => (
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
                  {dep.requiresSudo && (dep.installed ? dep.canUpdate && dep.updateAvailable !== false : dep.canInstall) && (
                    <span className="text-[10px] font-mono" style={{ color: t.textSecondary }} title="Runs in the built-in terminal">
                      sudo
                    </span>
                  )}
                  {dep.authOk === false && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: `${t.yellow}20`, color: t.yellow }}>
                      auth needed
                    </span>
                  )}
                </div>
                <div className="text-[11px] truncate mt-0.5" style={{ color: t.textSecondary }}>
                  {dep.version}
                  {dep.updateAvailable && dep.latestVersion && ` → ${dep.latestVersion}`}
                  {dep.authHint && (!dep.installed || dep.authOk === false) ? ` · ${dep.authHint}` : ''}
                </div>
              </div>
              {dep.installed && dep.updateAvailable === false ? (
                <span className="text-[11px]" style={{ color: t.textSecondary }}>up to date</span>
              ) : (dep.installed ? dep.canUpdate : dep.canInstall) && (
                <button
                  type="button"
                  disabled={Boolean(depsBusy)}
                  onClick={() => void store.run(dep, onNotify, onRunInTerminal)}
                  className="px-2.5 py-1 rounded text-[11px] shrink-0 disabled:opacity-40"
                  title={dep.installed && dep.updateAvailable == null ? 'Latest version cannot be checked' : undefined}
                  style={{
                    backgroundColor: t.bgMain,
                    border: `1px solid ${t.border}`,
                    color: dep.installed && dep.updateAvailable == null ? t.textSecondary : t.cyan,
                  }}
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
