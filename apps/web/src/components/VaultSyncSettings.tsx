import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Trash2 } from 'lucide-react';
import { hubFetch } from '../api';
import type { ThemeTokens } from '../theme';

const base = '/api/vault/sync';

type Status = {
  enabled: boolean;
  running: boolean;
  remote: string | null;
  lastAttempt: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  ahead: number;
  behind: number;
  held: { token: string; paths: string[] } | null;
  skipped: string[];
};

type Settings = {
  enabled: boolean;
  remote: string;
  branch: string;
  keyFile: string;
  knownHostsFile: string;
  settleMinutes: number;
  remoteCheckSeconds: number;
};

const card = 'rounded-2xl p-4 space-y-3 text-xs';
const input = 'w-full px-2.5 py-1.5 rounded-lg outline-none font-mono';
const button = 'px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 font-semibold disabled:opacity-40';
const tint = (color: string) => ({ backgroundColor: `${color}22`, color });
const when = (value: string | null) => (value ? new Date(value).toLocaleString() : 'never');

export function VaultSyncSettings({ t, onNotify }: { t: ThemeTokens; onNotify: (message: string) => void }) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState<'sync' | 'confirm' | 'save' | null>(null);
  const [draft, setDraft] = useState<Settings>();
  const [error, setError] = useState('');

  useEffect(() => {
    let stopped = false;
    const load = () => hubFetch<Status>(base)
      .then((next) => { if (!stopped) setStatus(next); })
      .catch((err) => { if (!stopped) setError(err.message); });
    void load();
    // Loaded once, so that polling never overwrites what is being typed.
    hubFetch<Settings>(`${base}/config`)
      .then((next) => { if (!stopped) setDraft(next); })
      .catch((err) => { if (!stopped) setError(err.message); });
    const timer = window.setInterval(load, 10_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);

  async function run(action: 'sync' | 'confirm') {
    if (busy) return;
    setBusy(action);
    setError('');
    try {
      const next = action === 'sync'
        ? await hubFetch<Status>(base, { method: 'POST' })
        : await hubFetch<Status>(`${base}/confirm-deletes`, {
          method: 'POST', body: JSON.stringify({ token: status?.held?.token }),
        });
      setStatus(next);
      if (!next.lastError && !next.held) onNotify('Vault synced.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (busy || !draft) return;
    setBusy('save');
    setError('');
    try {
      setStatus(await hubFetch<Status>(`${base}/config`, { method: 'PUT', body: JSON.stringify(draft) }));
      setDraft(await hubFetch<Settings>(`${base}/config`));
      onNotify('Vault sync settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const cardStyle = { backgroundColor: t.bgChrome, border: `1px solid ${t.borderSubtle}` };
  const alert = (message: string) => (
    <div role="alert" className="flex items-start gap-2 rounded-lg px-3 py-2 break-words" style={tint(t.red)}>
      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
      <span className="min-w-0">{message}</span>
    </div>
  );
  const syncing = busy === 'sync' || busy === 'confirm' || Boolean(status?.running);
  const inputStyle = { backgroundColor: t.bgElevated, border: `1px solid ${t.borderSubtle}`, color: t.textPrimary };
  const set = (patch: Partial<Settings>) => setDraft((current) => current && { ...current, ...patch });
  const field = (label: string, key: 'remote' | 'branch' | 'keyFile' | 'knownHostsFile', placeholder = '') => (
    <label className="block space-y-1">
      <span style={{ color: t.textSecondary }}>{label}</span>
      <input type="text" spellCheck={false} autoComplete="off" value={draft?.[key] ?? ''} placeholder={placeholder}
        onChange={(event) => set({ [key]: event.target.value })} className={input} style={inputStyle} />
    </label>
  );
  const numberField = (label: string, key: 'settleMinutes' | 'remoteCheckSeconds', min: number, max: number) => (
    <label className="block space-y-1">
      <span style={{ color: t.textSecondary }}>{label}</span>
      <input type="number" required min={min} max={max} step={1}
        value={Number.isNaN(draft?.[key]) ? '' : draft?.[key]}
        onChange={(event) => set({ [key]: event.target.valueAsNumber })} className={input} style={inputStyle} />
    </label>
  );

  return (
    <div className="space-y-4 max-w-2xl">
      <section className={card} style={cardStyle}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Vault Sync</h2>
          <button type="button" disabled={busy !== null || syncing || !status?.enabled} onClick={() => void run('sync')}
            className={`${button} ml-auto`} style={tint(t.blue)}>
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} /> Sync now
          </button>
        </div>
        {status && !status.enabled && (
          <p style={{ color: t.textSecondary }}>
            Sync is off. Create the repository and its deploy key as in <code>docs/VAULT-SYNC.md</code>, then turn it on below.
          </p>
        )}
        {status && (
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1" style={{ color: t.textPrimary }}>
            <dt style={{ color: t.textSecondary }}>Repository</dt>
            <dd className="font-mono break-all">{status.remote ?? 'not set'}</dd>
            <dt style={{ color: t.textSecondary }}>Last success</dt>
            <dd>{when(status.lastSuccess)}</dd>
            <dt style={{ color: t.textSecondary }}>Last attempt</dt>
            <dd>{when(status.lastAttempt)}</dd>
            <dt style={{ color: t.textSecondary }}>Ahead / behind</dt>
            <dd>{status.ahead} / {status.behind}</dd>
          </dl>
        )}
        {status?.lastError && alert(status.lastError)}
        {error && alert(error)}
      </section>

      {draft && (
        <form className={card} style={cardStyle} onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label className="flex items-center gap-2 font-semibold" style={{ color: t.textPrimary }}>
            <input type="checkbox" checked={draft.enabled} onChange={(event) => set({ enabled: event.target.checked })} />
            Sync the vault with a private repository
          </label>
          <p style={{ color: t.textSecondary }}>
            Notes from every domain, WORK included, are stored readable in this repository.
          </p>
          {field('Repository (SSH address)', 'remote', 'git@github.com:owner/repo.git')}
          {field('Branch', 'branch', 'main')}
          <p style={{ color: t.textSecondary }}>
            Changing the repository or branch starts a new history there: the vault as it is now, without
            earlier versions. Files that differ from what is already there get a conflict copy.
          </p>
          {field('Deploy key file', 'keyFile')}
          {field('Known hosts file', 'knownHostsFile')}
          <div className="grid grid-cols-2 gap-3">
            {numberField('Push after quiet for (minutes)', 'settleMinutes', 0, 1440)}
            {numberField('Check the remote every (seconds)', 'remoteCheckSeconds', 10, 86400)}
          </div>
          <button type="submit" disabled={busy !== null} className={button} style={tint(t.blue)}>
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </form>
      )}

      {status?.held && (
        <section className={card} style={{ ...cardStyle, border: `1px solid ${t.yellow}` }}>
          <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>
            {status.held.paths.length} incoming delete{status.held.paths.length === 1 ? '' : 's'} held
          </h2>
          <p style={{ color: t.textSecondary }}>
            Nothing is pulled or pushed until you decide. Confirming moves these notes to the vault trash.
            To keep them, restore them in your clone and push.
          </p>
          <ul className="max-h-48 overflow-auto font-mono space-y-0.5" style={{ color: t.textPrimary }}>
            {status.held.paths.map((path) => <li key={path} className="break-all">{path}</li>)}
          </ul>
          <button type="button" disabled={busy !== null || syncing} onClick={() => void run('confirm')} className={button} style={tint(t.red)}>
            <Trash2 className="w-3.5 h-3.5" /> {busy === 'confirm' ? 'Deleting…' : 'Confirm deletes'}
          </button>
        </section>
      )}

      {status && status.skipped.length > 0 && (
        <section className={card} style={cardStyle}>
          <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Not mirrored</h2>
          <ul className="max-h-48 overflow-auto font-mono space-y-0.5" style={{ color: t.textSecondary }}>
            {status.skipped.map((item) => <li key={item} className="break-all">{item}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
