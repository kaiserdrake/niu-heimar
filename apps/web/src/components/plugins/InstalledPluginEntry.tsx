import { useState, type ReactNode } from 'react';
import type { DomainName } from '@9hub/plugin-sdk/v2';
import type { InstalledPlugin } from '../../plugins/installedApi';
import { toggleDomain } from '../pluginSettingsModel';
import { sourceText, switchList } from './installedModel';
import { Button, DomainButtons, WorkSwitch, type Theme } from './ui';

export interface EntryActions {
  review(mode: 'enable' | 'update'): void;
  turnOff(): void;
  setSwitches(domains: DomainName[], work: boolean): void;
  /** Without a link, checks the source it came from. */
  update(url?: string): void;
  /** Reads a linked folder again. */
  reload(): void;
  rollback(): void;
  remove(): void;
}

export function InstalledPluginEntry({ t, plugin, canManage, incompatible, hidden, actions, children }: Theme & {
  plugin: InstalledPlugin;
  canManage: boolean;
  incompatible?: string;
  /** Command names a skill holds in the current domain. */
  hidden: string[];
  actions: EntryActions;
  /** The plugin's own settings. */
  children?: ReactNode;
}) {
  const { manifest, source, enabled, pending, previous } = plugin;
  const linked = source.type === 'link';
  const broken = plugin.status === 'broken';
  const [url, setUrl] = useState<string | null>(null);
  const badge = 'rounded px-2 py-0.5 text-xs';

  return <article className="rounded-xl border p-4 space-y-3" style={{ borderColor: t.border, background: t.bgChrome }}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold break-all">{plugin.name}</h3>
      <span style={{ color: t.textSecondary }}>{plugin.version}</span>
      <span className={badge} style={{ background: t.bgElevated, color: enabled ? t.green : t.textMuted }}>
        {enabled ? 'On' : 'Off'}
      </span>
      {linked && <span className={badge} style={{ background: t.bgElevated, color: t.yellow }}>Linked, not pinned</span>}
    </div>
    <p className="text-xs break-all" style={{ color: t.textSecondary }}>{sourceText(source)}</p>
    <p className="text-xs" style={{ color: t.textSecondary }}>
      Capabilities · {manifest.capabilities.join(', ') || 'None'}
      <br />Network · {manifest.network?.join(', ') || 'None'}
    </p>
    {broken && <p role="alert" style={{ color: t.red }}>Broken · {plugin.error}</p>}
    {incompatible && <p role="alert" style={{ color: t.red }}>Incompatible · {incompatible}</p>}
    {hidden.length > 0 && <p className="text-xs" style={{ color: t.yellow }}>
      Hidden in this domain · {hidden.join(', ')} {hidden.length > 1 ? 'are' : 'is'} used by a skill. The skill wins while it is enabled.
    </p>}
    {pending && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs" style={{ color: t.yellow }}>
      <span>Version {pending.version} asks for new permissions and waits for your approval.</span>
      <Button t={t} onClick={() => actions.review('update')}>Review update</Button>
    </div>}
    {enabled && <div className="space-y-2">
      <DomainButtons t={t} choices={['PERSONAL', 'EXTRAS']} allowed={manifest.domains} selected={plugin.domains}
        disabled={!canManage}
        onToggle={domain => actions.setSwitches(
          switchList(toggleDomain(plugin.domains, domain) as DomainName[], plugin.allowedInWork), plugin.allowedInWork)} />
      {manifest.domains.includes('WORK') && <WorkSwitch t={t} checked={plugin.allowedInWork} disabled={!canManage}
        onChange={work => actions.setSwitches(switchList(plugin.domains, work), work)} />}
    </div>}

    <div className="flex flex-wrap gap-2">
      {enabled
        ? <Button t={t} disabled={!canManage} onClick={actions.turnOff}>Turn off</Button>
        : <Button t={t} color={t.blue} disabled={broken} onClick={() => actions.review('enable')}>Review and enable</Button>}
      {linked
        ? <Button t={t} onClick={actions.reload}>Reload folder</Button>
        : <Button t={t} disabled={!canManage}
          onClick={() => source.type === 'url' ? setUrl(url === null ? source.url : null) : actions.update()}>
          {source.type === 'url' ? 'Update…' : 'Update from folder'}
        </Button>}
      {previous && <Button t={t} disabled={!canManage} onClick={actions.rollback}>Roll back to {previous.version}</Button>}
      <Button t={t} disabled={!canManage} onClick={actions.remove}>Remove</Button>
    </div>
    {url !== null && <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (url.trim()) actions.update(url.trim());
    }}>
      <label className="block text-xs" style={{ color: t.textSecondary }}>
        Link to the new release, on the same site
        <input type="text" value={url} onChange={event => setUrl(event.target.value)} spellCheck={false}
          className="mt-1 w-full rounded-lg px-3 py-2 text-xs font-mono"
          style={{ background: t.bgMain, color: t.textPrimary, border: `1px solid ${t.border}` }} />
      </label>
      <Button t={t} type="submit" color={t.blue} disabled={!canManage || !url.trim()}>Download update</Button>
    </form>}
    {children}
  </article>;
}
