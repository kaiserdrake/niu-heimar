import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { DomainName } from '@9hub/plugin-sdk';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { usePlugins } from '../plugins/PluginProvider';
import { panelSite } from '../plugins/iframe';
import type { PluginRow } from '../plugins/types';
import type { ThemeTokens } from '../theme';
import { toggleDomain, urlPluginForm } from './pluginSettingsModel';

type Theme = { t: ThemeTokens };
const defaults: DomainName[] = ['PERSONAL', 'EXTRAS'];
const choices: DomainName[] = [...defaults, 'WORK'];

function Domains({ t, selected, allowed, change }: Theme & {
  selected: DomainName[]; allowed?: readonly DomainName[]; change(value: DomainName[]): void;
}) {
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    Allowed domains
    {choices.map(domain => <label key={domain} className="flex items-center gap-1.5 rounded-full border px-2 py-1"
      style={{ borderColor: selected.includes(domain) ? t.blue : t.border }}>
      <input type="checkbox" checked={selected.includes(domain)} disabled={allowed && !allowed.includes(domain)}
        onChange={() => change(toggleDomain(selected, domain))} />
      {!allowed && domain === 'WORK' ? 'Allow in WORK' : domain}
    </label>)}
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
      <label className="ml-auto"><input type="checkbox" checked={enabled}
        onChange={() => run(() => setEnabled(id, !enabled))} /> Enabled</label>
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
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [domains, setDomains] = useState(defaults);
  const [storage, setStorage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const site = panelSite(url.trim(), location.href);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const inputStyle = { background: t.bgMain, borderColor: t.border };

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save plugin changes.'); }
    finally { setBusy(false); }
  }

  return <fieldset disabled={busy} className="max-w-2xl min-w-0 space-y-4 text-sm" style={{ color: t.textPrimary }}>
    <form ref={form} className="space-y-3 rounded-xl border p-4" style={{ borderColor: t.border, background: t.bgChrome }}
      onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          await add(urlPluginForm(name, url, domains, !!site && storage));
          setName('');
          setUrl('');
          setDomains(defaults);
          setStorage(false);
        });
      }}>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-semibold">Add a plugin</h2>
      </div>
      <div className="flex flex-wrap gap-2">
        <input required aria-label="Plugin name" placeholder="Name" className="min-w-0 flex-1 rounded border p-2"
          style={inputStyle} value={name} onChange={e => setName(e.target.value)} />
        <input required aria-label="Plugin URL" placeholder="https://board.example.org/" className="min-w-0 flex-auto rounded border p-2"
          style={inputStyle} value={url} onChange={e => { setUrl(e.target.value); setStorage(false); }} />
      </div>
      <Domains t={t} selected={domains} change={setDomains} />
      {site && <SiteStorage t={t} checked={storage} change={setStorage} />}
      <button className="rounded-lg px-3 py-1.5 font-semibold disabled:opacity-50" disabled={!domains.length}
        style={{ background: t.blue, color: t.bgMain }}>+Plugin</button>
    </form>
    {error && <p role="alert" className="sticky top-0 p-2" style={{ color: t.red, background: t.bgMain }}>{error}</p>}
    <h2 className="font-semibold">Plugins ({rows.length})</h2>
    {rows.map(row => <PluginEntry key={row.manifest.id} row={row} t={t} run={run} />)}
  </fieldset>;
}
