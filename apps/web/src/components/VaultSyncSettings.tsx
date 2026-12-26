import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Trash2 } from 'lucide-react';
import { hubFetch } from '../api';
import { getAccentTextColor, type ThemeTokens } from '../theme';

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
  gitAuthor: { name: string; email: string };
  settleMinutes: number;
  remoteCheckSeconds: number;
};

const card = 'rounded-xl p-4 space-y-4 text-xs';
const input = 'w-full rounded-md px-2.5 py-1.5';
const button = 'px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 font-semibold disabled:opacity-40';
const tint = (color: string) => ({ backgroundColor: `${color}22`, color });
const when = (value: string | null) => (value ? new Date(value).toLocaleString() : 'never');

export function VaultSyncSettings({ t, onNotify }: { t: ThemeTokens; onNotify: (message: string) => void }) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState<'sync' | 'confirm' | 'save' | 'save_sync' | null>(null);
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

  async function save(syncAfterSave: boolean) {
    if (busy || !draft) return;
    setBusy(syncAfterSave ? 'save_sync' : 'save');
    setError('');
    try {
      let next = await hubFetch<Status>(`${base}/config`, { method: 'PUT', body: JSON.stringify(draft) });
      if (syncAfterSave) next = await hubFetch<Status>(base, { method: 'POST' });
      setStatus(next);
      setDraft(await hubFetch<Settings>(`${base}/config`));
      // A failed or held sync is shown by the status below.
      if (!syncAfterSave) onNotify('Vault sync settings saved');
      else if (!next.lastError && !next.held) onNotify('Vault sync settings saved & synced');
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
  const syncing = busy === 'sync' || busy === 'confirm' || busy === 'save_sync' || Boolean(status?.running);
  const fieldStyle = { backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary };
  const divider = { borderTop: `1px solid ${t.borderSubtle}` };
  const set = (patch: Partial<Settings>) => setDraft((current) => current && { ...current, ...patch });
  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string, mono = true) => (
    <label className="block space-y-1">
      <span className="block text-[11px]" style={{ color: t.textSecondary }}>{label}</span>
      <input type="text" spellCheck={false} autoComplete="off" value={value} placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)} className={`${input} ${mono ? 'font-mono' : ''}`} style={fieldStyle} />
    </label>
  );
  const numberRow = (label: string, key: 'settleMinutes' | 'remoteCheckSeconds', min: number, max: number) => (
    <label className="flex items-center justify-between gap-3">
      <span style={{ color: t.textSecondary }}>{label}</span>
      <input type="number" required min={min} max={max} step={1}
        value={Number.isNaN(draft?.[key]) ? '' : draft?.[key]}
        onChange={(event) => set({ [key]: event.target.valueAsNumber })}
        className="w-24 rounded-md px-2 py-1 font-mono text-center" style={fieldStyle} />
    </label>
  );

  return (
    <section className="space-y-3 max-w-2xl">
      <h2 className="text-[15px] font-semibold" style={{ color: t.textPrimary }}>Vault Repository</h2>
      <p className="text-xs leading-relaxed" style={{ color: t.textSecondary }}>
        Configure the private Git repository that the vault is synced with, both ways.
      </p>
      {draft && (
        <form className={card} style={cardStyle} onSubmit={(event) => { event.preventDefault(); void save(false); }}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1">
              {field('Repository URL', draft.remote, (remote) => set({ remote }), 'git@github.com:user/vault.git')}
              <p className="text-[10.5px] leading-snug" style={{ color: t.textMuted }}>
                Use an SSH URL (git@github.com:...) or a configured git credential helper for non-interactive push.
              </p>
            </div>
            {field('Branch', draft.branch, (branch) => set({ branch }), 'main')}
          </div>
          <p style={{ color: t.textSecondary }}>
            Notes from every domain, WORK included, are stored readable there. Changing the repository or branch
            starts a new history: the vault as it is now, without earlier versions.
          </p>

          <div className="pt-3 space-y-2.5" style={divider}>
            <div className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>Sync Behavior</div>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span style={{ color: t.textSecondary }}>Enable vault sync</span>
              <button type="button" role="switch" aria-checked={draft.enabled} onClick={() => set({ enabled: !draft.enabled })}
                className="w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
                style={{ backgroundColor: draft.enabled ? t.blue : t.bgElevated, justifyContent: draft.enabled ? 'flex-end' : 'flex-start' }}>
                <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
              </button>
            </label>
            {numberRow('Push after quiet for (minutes)', 'settleMinutes', 0, 1440)}
            {numberRow('Check the remote every (seconds)', 'remoteCheckSeconds', 10, 86400)}
          </div>

          <div className="pt-3 space-y-2.5" style={divider}>
            <div className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>Git Author</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {field('Name', draft.gitAuthor.name, (name) => set({ gitAuthor: { ...draft.gitAuthor, name } }), 'niu-heimar', false)}
              {field('Email', draft.gitAuthor.email, (email) => set({ gitAuthor: { ...draft.gitAuthor, email } }), 'vault@niu-heimar.invalid', false)}
            </div>
          </div>

          <div className="pt-3 flex items-center justify-end gap-2" style={divider}>
            <button type="submit" disabled={busy !== null} className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50 niu-hover-surface"
              style={fieldStyle}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </button>
            <button type="button" disabled={busy !== null || !draft.enabled || !draft.remote.trim()}
              onClick={(event) => { if (event.currentTarget.form?.reportValidity()) void save(true); }}
              className={button} style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}>
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'save_sync' ? 'animate-spin' : ''}`} />
              {busy === 'save_sync' ? 'Saving & Syncing…' : 'Save & Sync'}
            </button>
          </div>
        </form>
      )}

      <section className={card} style={cardStyle}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[11px] font-semibold" style={{ color: t.textPrimary }}>Status</h3>
          <button type="button" disabled={busy !== null || syncing || !status?.enabled} onClick={() => void run('sync')}
            className={`${button} ml-auto`} style={tint(t.blue)}>
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} /> Sync now
          </button>
        </div>
        {status && !status.enabled && (
          <p style={{ color: t.textSecondary }}>
            Sync is off. Create a private repository as in <code>docs/VAULT-SYNC.md</code>, then turn it on above.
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
    </section>
  );
}
