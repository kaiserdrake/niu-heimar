// Which installed plugins run here, and who owns a contested name.

import { shortcutKey, type DomainName } from '@9hub/plugin-sdk/v2';
import { claimCommandNames } from '../hostCommands';
import type { InstalledPlugin } from '../installedApi';
import type { PluginRow } from '../types';

export interface InstalledRow {
  plugin: InstalledPlugin;
  /** Runs in the current domain. */
  active: boolean;
  /** Why it cannot run at all, e.g. a command name that is taken. */
  incompatible?: string;
}

/** Built-in plugins keep their names; then the installed plugin enabled first. */
export function installedRows(
  plugins: readonly InstalledPlugin[], builtins: readonly PluginRow[], domain: DomainName | null,
): InstalledRow[] {
  const names = new Map<string, string>();
  const shortcuts = new Set<string>();
  const shortcutsOf = (commands: readonly { shortcut?: string }[]) =>
    commands.flatMap(command => command.shortcut ? [shortcutKey(command.shortcut)] : []);
  for (const row of builtins) {
    if (!row.enabled || row.incompatible) continue;
    const commands = row.manifest.commands ?? [];
    claimCommandNames(row.manifest.name, commands, names);
    shortcutsOf(commands).forEach(key => shortcuts.add(key));
  }
  const ordered = [...plugins].sort((a, b) => (a.enabledAt ?? Infinity) - (b.enabledAt ?? Infinity));
  const rows = new Map(ordered.map(plugin => {
    const commands = plugin.manifest.commands ?? [];
    const keys = shortcutsOf(commands);
    const duplicate = keys.find(key => shortcuts.has(key));
    // A plugin that is off only learns whether it would collide.
    const incompatible = duplicate ? 'Duplicate shortcut ' + duplicate
      : claimCommandNames(plugin.manifest.name, commands, plugin.enabled ? names : new Map(names));
    if (plugin.enabled && !incompatible) keys.forEach(key => shortcuts.add(key));
    const active = plugin.enabled && plugin.status === 'ok' && !incompatible
      && domain !== null && plugin.assetBase[domain] !== undefined;
    return [plugin.id, { plugin, active, incompatible }];
  }));
  return plugins.map(plugin => rows.get(plugin.id)!);
}
