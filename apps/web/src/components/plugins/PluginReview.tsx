// What a plugin asks for, shown before it is enabled and before an update with new permissions.

import { useState, type ReactNode } from 'react';
import type { DomainName, PluginManifestV2 } from '@9hub/plugin-sdk/v2';
import type { InstalledPlugin } from '../../plugins/installedApi';
import { toggleDomain } from '../pluginSettingsModel';
import {
  CAPABILITY_TEXT, changeLines, defaultSwitches, NETWORK_CAVEAT, networkText, sourceText, switchList,
  type Conflict,
} from './installedModel';
import { Button, DomainButtons, WorkSwitch, type Theme } from './ui';

export interface ReviewProps extends Theme {
  /** As the hub reports it now. */
  plugin: InstalledPlugin;
  /** `update` reviews `plugin.pending`. */
  mode: 'enable' | 'update';
  conflicts(manifest: PluginManifestV2): Conflict[];
  canManage: boolean;
  busy: boolean;
  onEnable(fingerprint: string, domains: DomainName[], work: boolean): void;
  onApprove(fingerprint: string): void;
  onDiscard(): void;
  onClose(): void;
}

function subject(plugin: InstalledPlugin, mode: ReviewProps['mode']) {
  if (mode === 'enable') return plugin;
  return plugin.pending && { ...plugin.pending, pinned: plugin.pending.source.type !== 'link' };
}

function Section({ t, title, children }: Theme & { title: string; children: ReactNode }) {
  return <section className="space-y-1">
    <h3 className="text-xs font-semibold uppercase" style={{ color: t.textMuted }}>{title}</h3>
    {children}
  </section>;
}

export function PluginReview(props: ReviewProps) {
  const { t, plugin, mode, busy, canManage, onClose } = props;
  const live = subject(plugin, mode);
  // What the user is reading. Only its fingerprint is ever sent.
  const [shown, setShown] = useState(live);
  const [switches, setSwitches] = useState(() => defaultSwitches(plugin));

  if (!live || !shown) return <div className="max-w-2xl space-y-3 text-sm" style={{ color: t.textPrimary }}>
    <p>There is no update waiting for approval.</p>
    <Button t={t} onClick={onClose}>Back</Button>
  </div>;

  const changed = live.fingerprint !== shown.fingerprint;
  const { manifest, source, fingerprint, pinned } = shown;
  const conflicts = props.conflicts(manifest);
  const hosts = manifest.network ?? [];
  const commands = manifest.commands ?? [];
  const work = switches.work && manifest.domains.includes('WORK');
  const selected = switches.domains.filter(domain => manifest.domains.includes(domain));
  const changes = mode === 'update' && plugin.pending ? changeLines(plugin.pending.changes) : [];
  const muted = { color: t.textSecondary };

  return <div className="max-w-2xl min-w-0 space-y-4 text-sm" style={{ color: t.textPrimary }}>
    <div className="space-y-1">
      <h2 className="font-semibold break-all">
        {mode === 'update' ? 'Review update: ' : 'Review: '}{manifest.name}
      </h2>
      <p style={muted}>
        Version {mode === 'update' ? plugin.version + ' → ' + manifest.version : manifest.version}
        {' · '}id <code>{manifest.id}</code>
      </p>
      {manifest.description && <p className="break-words">{manifest.description}</p>}
    </div>

    {!pinned && <p role="alert" style={{ color: t.yellow }}>
      Linked, not pinned. The files are served from the folder, so they can change at any time without
      another review. Only new permissions wait for your approval.
      {mode === 'update' && ' The new files are already in use; the new permissions are not.'}
    </p>}

    {mode === 'update' && <Section t={t} title="New in this update">
      {changes.length ? changes.map(line =>
        <p key={line.label} className="break-all" style={{ color: t.yellow }}>
          {line.label}: {line.values.join(', ')}
        </p>) : <p style={muted}>No new permissions.</p>}
    </Section>}

    <Section t={t} title="Source">
      <p className="break-all">{sourceText(source)}</p>
      <p className="break-all text-xs" style={muted}>
        {pinned ? 'Fingerprint (SHA-256 of the files)' : 'Manifest fingerprint (the other files are not pinned)'}
        : <code>{fingerprint}</code>
      </p>
      {shown.archiveSha256 && <p className="break-all text-xs" style={muted}>
        Archive SHA-256: <code>{shown.archiveSha256}</code>
      </p>}
      <p className="text-xs" style={muted}>
        {shown.files} files, {(shown.unpackedBytes / 1024 / 1024).toFixed(1)} MB. A fingerprint shows that the
        files are the ones you approved, not who wrote them.
      </p>
    </Section>

    <Section t={t} title="Capabilities">
      {manifest.capabilities.length
        ? <ul className="space-y-1">{manifest.capabilities.map(capability => <li key={capability}>
          <code>{capability}</code> <span style={muted}>{CAPABILITY_TEXT[capability]}</span>
        </li>)}</ul>
        : <p style={muted}>None</p>}
    </Section>

    <Section t={t} title="Network hosts">
      {hosts.length
        ? <ul>{hosts.map(host => <li key={host} className="break-all"><code>{host}</code></li>)}</ul>
        : <p style={muted}>None</p>}
      <p className="text-xs" style={muted}>{networkText(hosts)}</p>
      <p className="text-xs" style={{ color: t.yellow }}>{NETWORK_CAVEAT}</p>
    </Section>

    <Section t={t} title="Commands">
      {commands.length
        ? <ul className="space-y-1">{commands.map(command => <li key={command.id} className="break-all">
          <code>{[command.slash, ...command.aliases ?? []].filter(Boolean).join(', ') || command.id}</code>
          {command.args && <span style={muted}> {command.args.hint ?? '[text]'}</span>}
          {command.shortcut && <span style={muted}> · {command.shortcut}</span>}
          <span style={muted}> · {command.title}</span>
        </li>)}</ul>
        : <p style={muted}>None</p>}
      {(manifest.imageActions?.length ?? 0) > 0 && <p style={muted}>
        Image buttons: {manifest.imageActions!.map(action => action.label).join(', ')}
      </p>}
    </Section>

    <Section t={t} title="Domains">
      <p>{manifest.domains.join(', ')}</p>
    </Section>

    <Section t={t} title="Name conflicts">
      {conflicts.length
        ? conflicts.map(conflict => <p key={conflict.text} className="break-words"
          style={{ color: conflict.effect === 'blocks' ? t.red : t.yellow }}>{conflict.text}</p>)
        : <p style={muted}>None</p>}
    </Section>

    {changed && <div role="alert" className="space-y-2" style={{ color: t.red }}>
      <p>The plugin changed while you were reading. Review it again.</p>
      <Button t={t} onClick={() => setShown(live)}>Show the new version</Button>
    </div>}

    <div className="space-y-3 rounded-xl border p-4" style={{ borderColor: t.border, background: t.bgChrome }}>
      {mode === 'enable' && <>
        <DomainButtons t={t} choices={['PERSONAL', 'EXTRAS']} allowed={manifest.domains} selected={selected}
          onToggle={domain => setSwitches({ ...switches, domains: toggleDomain(switches.domains, domain) })} />
        {manifest.domains.includes('WORK') && <WorkSwitch t={t} checked={work}
          onChange={value => setSwitches({ ...switches, work: value })} />}
      </>}
      {mode === 'update' && <p className="text-xs" style={muted}>
        Approving does not switch on a domain.{' '}
        {plugin.allowedInWork ? 'The plugin is allowed in WORK, so the update runs there too.'
          : 'WORK stays off.'}
      </p>}
      <div className="flex flex-wrap gap-2">
        {mode === 'enable'
          ? <Button t={t} color={t.blue} disabled={busy || changed || !canManage || (!selected.length && !work)}
            onClick={() => props.onEnable(fingerprint, switchList(selected, work), work)}>Enable</Button>
          : <Button t={t} color={t.blue} disabled={busy || changed || !canManage}
            onClick={() => props.onApprove(fingerprint)}>Approve update</Button>}
        {mode === 'update' && pinned &&
          <Button t={t} disabled={busy || !canManage} onClick={props.onDiscard}>Discard update</Button>}
        <Button t={t} onClick={onClose}>{mode === 'enable' && !plugin.enabled ? 'Keep it off' : 'Back'}</Button>
      </div>
      {mode === 'enable' && !selected.length && !work &&
        <p className="text-xs" style={muted}>Choose at least one domain to enable it.</p>}
    </div>
  </div>;
}
