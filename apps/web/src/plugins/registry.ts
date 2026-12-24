import { isCompatible, shortcutKey, validateManifest, type DomainName, type PluginManifest } from '@9hub/plugin-sdk';
import annotateimg from './builtin/annotateimg';
import { claimCommandNames } from './hostCommands';
import type { PluginConfig, PluginRow } from './types';

export const BUILTINS: readonly PluginManifest[] = [annotateimg];
export const BUILTIN_PLUGIN_IDS = BUILTINS.map(p => p.id);

export function mergePlugins(config: PluginConfig, domain: DomainName | null, builtins = BUILTINS) {
  const rows: PluginRow[] = [];
  const ids = new Set<string>();
  for (const manifest of builtins) {
    const { id, version, capabilities } = manifest;
    if (ids.has(id)) continue;
    ids.add(id);
    const state = config.state[id] ?? {};
    const domains = manifest.domains.filter(d => !state.domains || state.domains.includes(d));
    const enabled = state.enabled !== false;
    const incompatible = isCompatible(manifest)
      ? validateManifest(manifest)[0] : 'Unsupported apiVersion ' + manifest.apiVersion;
    rows.push({ manifest, state, enabled, incompatible, version, capabilities, domains, active: false });
  }
  // Enabled plugins keep their names first. A disabled one only learns whether it would collide.
  const names = new Map<string, string>();
  const shortcuts = new Set<string>();
  for (const row of [...rows].sort((a, b) => Number(b.enabled) - Number(a.enabled))) {
    if (!row.incompatible) {
      const commands = row.manifest.commands ?? [];
      const keys = commands.flatMap(cmd => cmd.shortcut ? [shortcutKey(cmd.shortcut)] : []);
      const duplicate = keys.find(key => shortcuts.has(key));
      row.incompatible = duplicate ? 'Duplicate shortcut ' + duplicate
        : claimCommandNames(row.manifest.name, commands, row.enabled ? names : new Map(names));
      if (row.enabled && !row.incompatible) keys.forEach(key => shortcuts.add(key));
    }
    row.active = row.enabled && !row.incompatible && domain !== null && row.domains.includes(domain);
  }
  return rows;
}

export function activePlugins(config: PluginConfig, domain: DomainName) {
  return mergePlugins(config, domain).filter(row => row.active);
}

export function shortcutBlocked(context: {
  modal: boolean; terminalOrNote: boolean; editable: boolean; prompt: boolean;
}) {
  return context.modal || context.terminalOrNote || (context.editable && !context.prompt);
}

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'keyCode' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat'>;
export function matchesShortcut(e: Key, shortcut: string) {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  const modifiers = [e.altKey && 'alt', e.ctrlKey && 'ctrl', e.metaKey && 'meta', e.shiftKey && 'shift'].filter(Boolean);
  return [e.key, e.code.replace(/^Key/, '')].some(key =>
    shortcutKey([...modifiers, key].join('+')) === shortcutKey(shortcut));
}
