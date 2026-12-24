import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { DomainName } from '@9hub/plugin-sdk';
import type { PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import { errorMessage } from '../api';
import { PluginBoundary } from '../plugins/PluginBoundary';
import { PluginSurface } from '../plugins/frame/PluginSurface';
import { skillCommandNames, skillHiddenLabels } from '../plugins/hostCommands';
import {
  installedPluginsApi, refreshInstalledPlugins, useInstalledPlugins, type InstalledPlugin,
} from '../plugins/installedApi';
import { usePlugins } from '../plugins/PluginProvider';
import type { PluginRow } from '../plugins/types';
import type { ThemeTokens } from '../theme';
import { ConfirmDialog } from './ConfirmDialog';
import { toggleDomain } from './pluginSettingsModel';
import { AddPlugin } from './plugins/AddPlugin';
import { InstalledPluginEntry } from './plugins/InstalledPluginEntry';
import { managementText, nameConflicts } from './plugins/installedModel';
import { PluginReview } from './plugins/PluginReview';
import { Button, DomainButtons, type Theme } from './plugins/ui';

type Run = (action: () => Promise<void>) => Promise<boolean>;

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

function PluginEntry({ row, t, run }: Theme & { row: PluginRow; run: Run }) {
  const { setEnabled, setDomains, disable, skillConflicts } = usePlugins();
  const { manifest, enabled, incompatible, active, domains } = row;
  const hidden = active ? skillConflicts(row) : [];
  const { name, id, sourceRevision } = manifest;
  return <article className="rounded-xl border p-4 space-y-3" style={{ borderColor: t.border, background: t.bgChrome }}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold break-all">{name}</h3>
      <span style={{ color: t.textSecondary }}>{row.version}</span>
      <span className="rounded px-2 py-0.5 text-xs" style={{ background: t.bgElevated }}>Built in</span>
      <button type="button" role="switch" aria-checked={enabled} aria-label={`${name} enabled`}
        onClick={() => void run(() => setEnabled(id, !enabled))}
        className="ml-auto w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center"
        style={{ backgroundColor: enabled ? t.blue : t.bgElevated, justifyContent: enabled ? 'flex-end' : 'flex-start' }}>
        <span className="w-4 h-4 rounded-full bg-white shadow-sm block" />
      </button>
    </div>
    {sourceRevision && <div className="break-all">Source revision <code>{sourceRevision}</code></div>}
    <p className="text-xs" style={{ color: t.textSecondary }}>Capabilities · {row.capabilities.join(', ') || 'None'}</p>
    {incompatible && <p role="alert" style={{ color: t.red }}>Incompatible · {incompatible}</p>}
    {hidden.length > 0 && <p className="text-xs" style={{ color: t.yellow }}>
      Hidden in this domain · {hidden.join(', ')} {hidden.length > 1 ? 'are' : 'is'} used by a skill. The skill wins while it is enabled.
    </p>}
    <DomainButtons t={t} choices={['PERSONAL', 'EXTRAS', 'WORK']} selected={domains} allowed={manifest.domains}
      onToggle={domain => void run(() => setDomains(id, toggleDomain(domains, domain) as DomainName[]))} />
    {active && manifest.settings &&
      <details className="rounded-lg border" style={{ borderColor: t.border }}>
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">Plugin Configuration</summary>
        <div className="p-3">
          <PluginBoundary name={name} disable={() => disable(id)}><SettingsSlot row={row} /></PluginBoundary>
        </div>
      </details>}
  </article>;
}

/** A settings page of an installed plugin. Its frame exists only while the section is open. */
function InstalledSettings({ plugin, surfaceId, t }: Theme & { plugin: InstalledPlugin; surfaceId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-lg border" style={{ borderColor: t.border }}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold">Plugin Configuration</summary>
    {open && <div className="p-3">
      <PluginSurface t={t} pluginId={plugin.id} surfaceId={surfaceId} type="settings" instance={surfaceId} />
    </div>}
  </details>;
}

export function PluginSettings({ t }: { t: ThemeTokens }) {
  const { rows, installed, domain, skills } = usePlugins();
  const { management, loaded, error: loadError } = useInstalledPlugins();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [adding, setAdding] = useState(false);
  const [review, setReview] = useState<{ id: string; mode: 'enable' | 'update' } | null>(null);
  const [removing, setRemoving] = useState<InstalledPlugin | null>(null);
  const [deletePreferences, setDeletePreferences] = useState(false);
  // Linked plugins pick up new builds, and other devices may have made changes.
  useEffect(() => { void refreshInstalledPlugins(); }, []);

  const canManage = management?.available === true;
  const blocked = managementText(management);
  const reviewed = installed.find(row => row.plugin.id === review?.id)?.plugin;

  async function run(action: () => Promise<void>) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorMessage(e) || 'Could not save plugin changes.');
      return false;
    } finally { setBusy(false); }
  }

  /** Names and shortcuts other plugins hold. */
  const conflicts = (id: string) => (manifest: PluginManifestV2) => nameConflicts(manifest, [
    ...rows.filter(row => row.enabled && !row.incompatible)
      .map(row => ({ name: row.manifest.name, commands: row.manifest.commands ?? [] })),
    ...installed.filter(row => row.plugin.enabled && row.plugin.id !== id)
      .map(row => ({ name: row.plugin.name, commands: row.plugin.manifest.commands ?? [] })),
  ], skills);

  const close = () => setReview(null);
  const messages = <>
    {error && <p role="alert" className="sticky top-0 p-2" style={{ color: t.red, background: t.bgMain }}>{error}</p>}
    {notice && <p role="status" style={{ color: t.green }}>{notice}</p>}
    {blocked && <p role="alert" className="rounded-xl border p-3" style={{ color: t.yellow, borderColor: t.yellow }}>
      {blocked}
    </p>}
  </>;

  if (review && reviewed) return <div className="space-y-4 text-sm" style={{ color: t.textPrimary }}>
    {messages}
    <PluginReview key={review.id + review.mode} t={t} plugin={reviewed} mode={review.mode} busy={busy}
      canManage={canManage} conflicts={conflicts(review.id)} onClose={close}
      onEnable={(fingerprint, domains, work) => void run(async () => {
        await installedPluginsApi.setState(review.id, { enabled: true, fingerprint, domains, allowedInWork: work });
        close();
      })}
      onApprove={fingerprint => void run(async () => {
        await installedPluginsApi.approve(review.id, fingerprint);
        close();
      })}
      onDiscard={() => void run(async () => {
        await installedPluginsApi.discardPending(review.id);
        close();
      })} />
  </div>;

  return <fieldset disabled={busy} className="max-w-2xl min-w-0 space-y-4 text-sm" style={{ color: t.textPrimary }}>
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-semibold">Plugins ({rows.length + installed.length})</h2>
      <span className="ml-auto">
        <Button t={t} color={t.blue} disabled={!canManage} onClick={() => setAdding(true)}>Add plugin</Button>
      </span>
    </div>
    {messages}
    {loadError && <p role="alert" style={{ color: t.red }}>Could not load installed plugins. {loadError}</p>}
    {busy && <p role="status" style={{ color: t.textSecondary }}>Working…</p>}
    {adding && <AddPlugin t={t} disabled={busy || !canManage} onClose={() => setAdding(false)}
      onAdd={source => run(async () => {
        const plugin = await installedPluginsApi.install(source);
        setReview({ id: plugin.id, mode: 'enable' });
      })} />}

    {rows.map(row => <PluginEntry key={row.manifest.id} row={row} t={t} run={run} />)}

    {!loaded && !loadError && <p style={{ color: t.textMuted }}>Loading installed plugins…</p>}
    {installed.map(({ plugin, active, incompatible }) => {
      const { id } = plugin;
      const surface = plugin.manifest.surfaces?.find(s => s.type === 'settings');
      return <InstalledPluginEntry key={id} t={t} plugin={plugin} canManage={canManage} incompatible={incompatible}
        hidden={active ? skillHiddenLabels(plugin.manifest.commands ?? [], skillCommandNames(skills, domain)) : []}
        actions={{
          review: mode => { setError(''); setNotice(''); setReview({ id, mode }); },
          turnOff: () => void run(async () => { await installedPluginsApi.setState(id, { enabled: false }); }),
          setSwitches: (domains, allowedInWork) => void run(async () => {
            await installedPluginsApi.setState(id, { domains, allowedInWork });
          }),
          update: url => void run(async () => {
            const result = await installedPluginsApi.update(id, url ? { url } : undefined);
            if (result.unchanged) setNotice(result.plugin.name + ' is already up to date.');
            else if (result.applied) setNotice(result.plugin.name + ' is now version ' + result.plugin.version + '.');
            else setReview({ id, mode: 'update' });
          }),
          reload: () => void run(refreshInstalledPlugins),
          rollback: () => void run(async () => {
            const { name, version } = await installedPluginsApi.rollback(id);
            setNotice(name + ' is back on version ' + version + '.');
          }),
          remove: () => { setDeletePreferences(false); setRemoving(plugin); },
        }}>
        {active && surface && <InstalledSettings plugin={plugin} surfaceId={surface.id} t={t} />}
      </InstalledPluginEntry>;
    })}

    {removing && <ConfirmDialog t={t} title={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}
      actions={[
        { label: 'Cancel', onClick: () => setRemoving(null) },
        {
          label: 'Remove', color: t.red,
          onClick: () => {
            const { id, name } = removing;
            setRemoving(null);
            void run(async () => {
              await installedPluginsApi.remove(id, deletePreferences);
              setNotice(name + ' was removed.');
            });
          },
        },
      ]}>
      <p style={{ color: t.textSecondary }}>
        This deletes 9hub's installed copy. {removing.source.type !== 'url' && 'Your folder is not touched.'}
      </p>
      <label className="flex items-start gap-2" style={{ color: t.textPrimary }}>
        <input type="checkbox" className="mt-0.5" checked={deletePreferences}
          onChange={event => setDeletePreferences(event.target.checked)} />
        <span>
          Also delete its saved preferences. Other browsers delete theirs when they next open 9hub.
        </span>
      </label>
    </ConfirmDialog>}
  </fieldset>;
}
