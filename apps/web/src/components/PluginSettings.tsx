import { lazy, Suspense, useMemo, useState } from 'react';
import type { DomainName } from '@9hub/plugin-sdk';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { usePlugins } from '../plugins/PluginProvider';
import type { PluginRow } from '../plugins/types';
import type { ThemeTokens } from '../theme';
import { toggleDomain } from './pluginSettingsModel';

type Theme = { t: ThemeTokens };
const choices: DomainName[] = ['PERSONAL', 'EXTRAS', 'WORK'];

function Domains({ t, selected, allowed, change }: Theme & {
  selected: DomainName[]; allowed: readonly DomainName[]; change(value: DomainName[]): void;
}) {
  return <div className="flex flex-wrap items-center gap-1.5 text-xs">
    <span style={{ color: t.textMuted }}>Allowed domains</span>
    {choices.map(domain => {
      const active = selected.includes(domain);
      return <button key={domain} type="button" aria-pressed={active}
        disabled={!allowed.includes(domain)}
        onClick={() => change(toggleDomain(selected, domain))}
        className="px-2.5 py-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-40"
        style={{
          backgroundColor: active ? t.blue : t.bgMain,
          color: active ? '#ffffff' : t.textSecondary,
          border: `1px solid ${active ? t.blue : t.border}`,
        }}>
        {domain}
      </button>;
    })}
  </div>;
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
  const { setEnabled, setDomains, disable } = usePlugins();
  const { manifest, enabled, incompatible, active, domains } = row;
  const { name, id, sourceRevision } = manifest;
  return <article className="rounded-xl border p-4 space-y-3" style={{ borderColor: t.border, background: t.bgChrome }}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold break-all">{name}</h3>
      <span style={{ color: t.textSecondary }}>{row.version}</span>
      <span className="rounded px-2 py-0.5 text-xs" style={{ background: t.bgElevated }}>Built in</span>
      <button type="button" role="switch" aria-checked={enabled} aria-label={`${name} enabled`}
        onClick={() => run(() => setEnabled(id, !enabled))}
        className="ml-auto w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
        style={{ backgroundColor: enabled ? t.blue : t.bgElevated, justifyContent: enabled ? 'flex-end' : 'flex-start' }}>
        <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
      </button>
    </div>
    {sourceRevision && <div className="break-all">Source revision <code>{sourceRevision}</code></div>}
    <p className="text-xs" style={{ color: t.textSecondary }}>Capabilities · {row.capabilities.join(', ') || 'None'}</p>
    {incompatible && <p role="alert" style={{ color: t.red }}>Incompatible · {incompatible}</p>}
    <Domains t={t} selected={domains} allowed={manifest.domains}
      change={next => run(() => setDomains(id, next))} />
    {active && manifest.settings &&
      <details className="rounded-lg border" style={{ borderColor: t.border }}>
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">Plugin Configuration</summary>
        <div className="p-3">
          <PluginBoundary name={name} disable={() => disable(id)}><SettingsSlot row={row} /></PluginBoundary>
        </div>
      </details>}
  </article>;
}

export function PluginSettings({ t }: Theme) {
  const { rows } = usePlugins();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save plugin changes.'); }
    finally { setBusy(false); }
  }

  return <fieldset disabled={busy} className="max-w-2xl min-w-0 space-y-4 text-sm" style={{ color: t.textPrimary }}>
    <h2 className="font-semibold">Plugins ({rows.length})</h2>
    {error && <p role="alert" className="sticky top-0 p-2" style={{ color: t.red, background: t.bgMain }}>{error}</p>}
    {rows.map(row => <PluginEntry key={row.manifest.id} row={row} t={t} run={run} />)}
  </fieldset>;
}
