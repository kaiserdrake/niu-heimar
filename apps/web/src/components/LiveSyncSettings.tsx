import { useEffect, useState } from 'react';
import { AlertCircle, Check, Eye, EyeOff, RefreshCw, RotateCw } from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';

const base = '/api/vault/livesync';
const fields = [
  ['couchDB_URI', 'CouchDB URI', 'https://...'],
  ['couchDB_DBNAME', 'Database Name', ''],
  ['couchDB_USER', 'Username', ''],
  ['couchDB_PASSWORD', 'Password', 'Enter CouchDB password'],
  ['passphrase', 'E2EE Passphrase', 'Enter E2EE passphrase'],
] as const;

type Field = typeof fields[number][0];
type Config = {
  configured: boolean;
  settingsPath: string;
  couchDB_URI: string;
  couchDB_DBNAME: string;
  couchDB_USER: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  encrypt: boolean;
  E2EEAlgorithm: string;
  usePathObfuscation: boolean;
  service: {
    available: boolean;
    activeState: string;
    subState: string;
    restarts: number;
    lastError: string | null;
  };
  domains: { domain: string; running: boolean }[];
};
type Result = { ok: boolean; message: string };
type Action = 'refresh' | 'restart' | 'test' | 'save' | 'saveRestart';

const card = 'rounded-2xl p-4 space-y-3 text-xs';
const button = 'px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 font-semibold disabled:opacity-40';
const pill = 'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold';
const tint = (color: string) => ({ backgroundColor: `${color}22`, color });

function banner(message: string, color: string, ok = false) {
  const Icon = ok ? Check : AlertCircle;
  return (
    <div role={ok ? 'status' : 'alert'} className="flex items-start gap-2 rounded-lg px-3 py-2 break-words" style={tint(color)}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span className="min-w-0">{message}</span>
    </div>
  );
}

export function LiveSyncSettings({ t, onNotify }: { t: ThemeTokens; onNotify: (message: string) => void }) {
  const [config, setConfig] = useState<Config>();
  const [draft, setDraft] = useState<Partial<Record<Field, string>>>({});
  const [visible, setVisible] = useState<Partial<Record<Field, boolean>>>({});
  const [busy, setBusy] = useState<Action | null>('refresh');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    hubFetch<Config>(`${base}/config`, { signal: controller.signal })
      .then(setConfig)
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(null);
      });
    return () => controller.abort();
  }, []);

  const service = config?.service;
  const state = service?.available ? service.activeState : 'unavailable';
  const stateColor = state === 'active' ? t.green : state === 'activating' ? t.yellow : service?.available ? t.red : t.textMuted;
  const healthy = state === 'active' && service?.subState === 'running';
  const cardStyle = { backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` };
  const connection = {
    couchDB_URI: (draft.couchDB_URI ?? config?.couchDB_URI ?? '').trim(),
    couchDB_DBNAME: (draft.couchDB_DBNAME ?? config?.couchDB_DBNAME ?? '').trim(),
    couchDB_USER: (draft.couchDB_USER ?? config?.couchDB_USER ?? '').trim(),
    couchDB_PASSWORD: draft.couchDB_PASSWORD || undefined,
  };
  const canTest = !!(connection.couchDB_URI && connection.couchDB_DBNAME && connection.couchDB_USER
    && (connection.couchDB_PASSWORD || config?.hasPassword));
  const canSave = canTest && !!(draft.passphrase || config?.hasPassphrase);

  async function run(action: Action) {
    if (busy) return;
    setBusy(action);
    setError('');
    setResult(null);
    let saved = false;
    try {
      if (action === 'test') {
        setResult(await hubFetch<Result>(`${base}/test`, { method: 'POST', body: JSON.stringify(connection) }));
        return;
      }
      if (action === 'save' || action === 'saveRestart') {
        const updated = await hubFetch<Config>(`${base}/config`, {
          method: 'PUT',
          body: JSON.stringify({ ...connection, passphrase: draft.passphrase || undefined }),
        });
        saved = true;
        setDraft({});
        setVisible({});
        setConfig(updated);
        if (action === 'save') {
          onNotify('LiveSync settings saved.');
          return;
        }
      }
      if (action === 'restart' || action === 'saveRestart') {
        const response = await hubFetch<Result & { config: Config }>(`${base}/restart`, { method: 'POST' });
        if (response.config) setConfig(response.config);
        if (!response.ok) throw new Error(response.message);
        onNotify(saved ? 'LiveSync settings saved and service restarted.' : response.message);
      } else {
        setConfig(await hubFetch<Config>(`${base}/config`));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (action === 'test' || (!saved && action.startsWith('save'))) setResult({ ok: false, message });
      else setError(saved ? `Settings saved. Restart failed. ${message}` : message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <section className={card} style={cardStyle}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>LiveSync Service</h2>
          {service && <span className={pill} style={tint(stateColor)}>{state}</span>}
          {service && service.restarts > 0 && (
            <span className={pill} style={tint(t.yellow)}>{service.restarts} restart{service.restarts === 1 ? '' : 's'}</span>
          )}
          <div className="ml-auto flex gap-2">
            <button type="button" disabled={!!busy} onClick={() => void run('refresh')} className={button} style={tint(t.blue)}>
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button type="button" disabled={!!busy || !service?.available} onClick={() => void run('restart')} className={button} style={tint(t.blue)}>
              <RotateCw className="w-3.5 h-3.5" /> {busy === 'restart' ? 'Restarting…' : 'Restart Service'}
            </button>
          </div>
        </div>
        {config && (
          <div className="flex flex-wrap gap-2">
            {config.domains.map(({ domain, running }) => (
              <span key={domain} className={pill} style={{ backgroundColor: t.bgMain, color: t.textSecondary }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: running ? t.green : t.yellow }} />
                {domain}<span className="sr-only">{running ? ' running' : ' no heartbeat'}</span>
              </span>
            ))}
          </div>
        )}
        {!healthy && service?.lastError && banner(service.lastError, state === 'activating' ? t.yellow : t.red)}
        {error && banner(error, t.red)}
      </section>

      {config && (
        <form className={card} style={cardStyle} onSubmit={(e) => { e.preventDefault(); if (canSave) void run('save'); }}>
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>CouchDB Connection</h2>
            <div className="font-mono break-all" style={{ color: t.textMuted }}>{config.settingsPath}</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className={pill} style={tint(config.encrypt && config.E2EEAlgorithm === 'v2' ? t.green : t.yellow)}>E2EE v2</span>
            <span className={pill} style={tint(config.usePathObfuscation ? t.green : t.yellow)}>Path obfuscation</span>
            <span className={pill} style={tint(t.textSecondary)}>chmod 600</span>
          </div>
          <fieldset disabled={!!busy} className="space-y-3">
            {fields.map(([key, label, placeholder]) => {
              const secret = key === 'couchDB_PASSWORD' || key === 'passphrase';
              const saved = key === 'couchDB_PASSWORD' ? config.hasPassword : key === 'passphrase' && config.hasPassphrase;
              const Icon = visible[key] ? EyeOff : Eye;
              return (
                <div key={key} className="grid gap-1 sm:grid-cols-[8rem_1fr] sm:items-center sm:gap-3">
                  <label htmlFor={key} style={{ color: t.textSecondary }}>{label}</label>
                  <div className="relative">
                    <input
                      id={key}
                      type={secret && !visible[key] ? 'password' : key === 'couchDB_URI' ? 'url' : 'text'}
                      autoComplete={secret ? 'new-password' : 'off'}
                      spellCheck={false}
                      placeholder={saved ? 'Saved — leave blank to keep current' : placeholder}
                      value={draft[key] ?? (secret ? '' : config[key] ?? '')}
                      onChange={(e) => {
                        setResult(null);
                        setDraft({ ...draft, [key]: e.target.value });
                      }}
                      className={`w-full rounded-lg px-2.5 py-1.5 outline-none ${secret ? 'pr-9' : 'font-mono'}`}
                      style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary }}
                    />
                    {secret && (
                      <button
                        type="button"
                        aria-label={`${visible[key] ? 'Hide' : 'Show'} ${label}`}
                        onClick={() => setVisible({ ...visible, [key]: !visible[key] })}
                        className="absolute inset-y-0 right-0 px-2.5"
                        style={{ color: t.textMuted }}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {result && banner(result.message, result.ok ? t.green : t.red, result.ok)}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!canTest} onClick={() => void run('test')} className={button} style={tint(t.blue)}>
                {busy === 'test' ? 'Testing…' : 'Test Connection'}
              </button>
              <button type="submit" disabled={!canSave} className={`${button} ml-auto`} style={tint(t.blue)}>
                {busy === 'save' ? 'Saving…' : 'Save'}
              </button>
              <button type="button" disabled={!canSave || !service?.available} onClick={() => void run('saveRestart')}
                className={button} style={{ backgroundColor: t.blue, color: '#fff' }}>
                {busy === 'saveRestart' ? 'Saving & restarting…' : 'Save & Restart'}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </div>
  );
}
