import { lazy, Suspense, useMemo, useState } from 'react';
import type { DomainName } from '@9hub/plugin-sdk';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { usePlugins } from '../plugins/PluginProvider';
import { panelSite } from '../plugins/iframe';
import type { PluginRow } from '../plugins/types';
import type { ThemeTokens } from '../theme';
import { Modal } from './Modal';
import { toggleDomain, urlPluginForm } from './pluginSettingsModel';

type Theme = { t: ThemeTokens };
const defaults: DomainName[] = ['PERSONAL', 'EXTRAS'];
const choices: DomainName[] = [...defaults, 'WORK'];

function Domains({ t, selected, allowed, change }: Theme & {
  selected: DomainName[]; allowed?: readonly DomainName[]; change(value: DomainName[]): void;
}) {
  return <div className="flex flex-wrap items-center gap-1.5 text-xs">
    <span style={{ color: t.textMuted }}>Allowed domains</span>
    {choices.map(domain => {
      const active = selected.includes(domain);
      return <button key={domain} type="button" aria-pressed={active}
        disabled={allowed && !allowed.includes(domain)}
        onClick={() => change(toggleDomain(selected, domain))}
        className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-40"
        style={{
          backgroundColor: active ? t.blue : t.bgMain,
          color: active ? '#ffffff' : t.textSecondary,
          border: `1px solid ${active ? t.blue : t.border}`,
        }}>
        {!allowed && domain === 'WORK' ? 'Allow in WORK' : domain}
      </button>;
    })}
  </div>;
}

function SiteStorage({ t, checked, change }: Theme & { checked: boolean; change(value: boolean): void }) {
  return <label className="block">
    <input type="checkbox" checked={checked} onChange={e => change(e.target.checked)} /> Allow site storage and sign-in
    <span className="block text-xs" style={{ color: t.yellow }}>
      Only for trusted sites. This weakens isolation and can share sign-in and site data across WORK and PERSONAL.
    </span>
  </label>;
}

function SettingsSlot({ row }: { row: PluginRow }) {
  const { hostFor } = usePlugins();
  const load = row.manifest.settings;
  const Settings = useMemo(() => load && lazy(load), [load]);
  if (!Settings) return null;
  const host = hostFor(row);
  const session = host.session();
  return <Suspense fallback="Loading settings…">
    <Settings key={JSON.stringify(session)} host={host} />
  </Suspense>;
}

function PluginEntry({ row, t, run }: Theme & { row: PluginRow; run(action: () => Promise<void>): void }) {
  const { remove, setEnabled, setDomains, setSiteStorage, disable } = usePlugins();
  const { manifest, enabled, state, incompatible, active, domains } = row;
  const { name, id, sourceRevision } = manifest;
  const builtin = row.source === 'builtin';
  const sites = manifest.panels?.flatMap(p => p.type === 'iframe' ? [p.url] : []) ?? [];
  return <article className="rounded-xl border p-4 space-y-3" style={{ borderColor: t.border, background: t.bgChrome }}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold break-all">{name}</h3>
      <span style={{ color: t.textSecondary }}>{row.version}</span>
      <span className="rounded px-2 py-0.5 text-xs" style={{ background: t.bgElevated }}>{builtin ? 'Built in' : 'Installed'}</span>
      <button type="button" role="switch" aria-checked={enabled} aria-label={`${name} enabled`}
        onClick={() => run(() => setEnabled(id, !enabled))}
        className="ml-auto w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
        style={{ backgroundColor: enabled ? t.blue : t.bgElevated, justifyContent: enabled ? 'flex-end' : 'flex-start' }}>
        <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
      </button>
    </div>
    {sourceRevision && <div className="break-all">Source revision <code>{sourceRevision}</code></div>}
    {sites.map((url, i) => <div className="break-all" key={i}>{url}</div>)}
    <p className="text-xs" style={{ color: t.textSecondary }}>Capabilities · {row.capabilities.join(', ') || 'None'}</p>
    {incompatible && <p role="alert" style={{ color: t.red }}>Incompatible · {incompatible}</p>}
    <Domains t={t} selected={domains} allowed={builtin ? manifest.domains : undefined}
      change={next => run(() => setDomains(id, next))} />
    {!!sites.length && sites.every(url => panelSite(url, location.href)) &&
      <SiteStorage t={t} checked={!!state.allowSiteStorage} change={value => run(() => setSiteStorage(id, value))} />}
    {builtin && active && manifest.settings &&
      <details className="rounded-lg border" style={{ borderColor: t.border }}>
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">Plugin Configuration</summary>
        <div className="p-3">
          <PluginBoundary name={name} disable={() => disable(id)}><SettingsSlot row={row} /></PluginBoundary>
        </div>
      </details>}
    <div className="flex justify-between items-center gap-2">
      {!builtin && <button type="button" style={{ color: t.red }} onClick={() => {
        if (window.confirm('Remove ' + name + ' from this hub?')) run(() => remove(id));
      }}>Remove</button>}
    </div>
  </article>;
}

export function PluginSettings({ t }: Theme) {
  const { rows, add } = usePlugins();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [storage, setStorage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const site = panelSite(url.trim(), location.href);
  const inputStyle = { background: t.bgMain, borderColor: t.border };

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save plugin changes.'); }
    finally { setBusy(false); }
  }

  const close = () => { setOpen(false); setName(''); setUrl(''); setStorage(false); };

  return <fieldset disabled={busy} className="max-w-2xl min-w-0 space-y-4 text-sm" style={{ color: t.textPrimary }}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-semibold">Plugins ({rows.length})</h2>
      <button type="button" onClick={() => { setError(''); setOpen(true); }}
        className="rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ background: t.blue, color: '#ffffff' }}>
        + New Plugin
      </button>
    </div>
    {error && !open && <p role="alert" className="sticky top-0 p-2" style={{ color: t.red, background: t.bgMain }}>{error}</p>}
    {rows.map(row => <PluginEntry key={row.manifest.id} row={row} t={t} run={run} />)}
    {open && <Modal onClose={close} ariaLabel="New plugin">
      <form className="w-full max-w-md rounded-2xl p-4 space-y-3 text-xs font-mono shadow-2xl"
        style={{ backgroundColor: t.bgMain, border: `1px solid ${t.border}` }}
        onSubmit={e => {
          e.preventDefault();
          void run(async () => {
            await add(urlPluginForm(name, url, defaults, !!site && storage));
            close();
          });
        }}>
        <div className="text-[13px] font-semibold">New Plugin</div>
        <input required aria-label="Plugin name" placeholder="Name" className="w-full rounded border p-2"
          style={inputStyle} value={name} onChange={e => setName(e.target.value)} />
        <input required aria-label="Plugin source" placeholder="Plugin source, e.g. https://board.example.org/"
          className="w-full rounded border p-2" style={inputStyle} value={url}
          onChange={e => { setUrl(e.target.value); setStorage(false); }} />
        {site && <SiteStorage t={t} checked={storage} change={setStorage} />}
        {error && <p role="alert" style={{ color: t.red }}>{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} className="px-3 py-1.5 rounded-lg font-semibold"
            style={{ backgroundColor: t.bgElevated, color: t.textPrimary }}>Cancel</button>
          <button type="submit" disabled={busy} className="px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: '#ffffff' }}>Add Plugin</button>
        </div>
      </form>
    </Modal>}
  </fieldset>;
}
