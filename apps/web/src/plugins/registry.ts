import { isCompatible, validateManifest, type DomainName, type PluginManifest } from '@9hub/plugin-sdk';
import annotateimg from './builtin/annotateimg';
import type { PluginConfig, PluginRow } from './types';

export const BUILTINS: readonly PluginManifest[] = [annotateimg];
export const BUILTIN_PLUGIN_IDS = BUILTINS.map(p => p.id);

export function shortcutKey(value: string) {
  return value.toLowerCase().split('+').map(s => s.trim()).sort().join('+');
}

export function mergePlugins(config: PluginConfig, domain: DomainName | null, builtins = BUILTINS) {
  const rows: PluginRow[] = [];
  const ids = new Set<string>();
  const claimed = new Set<string>();
  function register(manifest: PluginManifest, source: PluginRow['source']) {
    const { id, version, capabilities } = manifest;
    if (ids.has(id)) return;
    ids.add(id);
    const state = config.state[id] ?? {};
    const domains = source === 'builtin'
      ? manifest.domains.filter(d => !state.domains || state.domains.includes(d))
      : (state.domains ?? manifest.domains).filter(d => d !== 'WORK' || state.allowedInWork === true);
    const enabled = state.enabled !== false;
    const errors = validateManifest(manifest);
    let incompatible = isCompatible(manifest) ? errors[0] : 'Unsupported apiVersion ' + manifest.apiVersion;
    if (!incompatible) {
      const keys = (manifest.commands ?? []).flatMap(cmd => [
        ...(cmd.shortcut ? ['shortcut ' + shortcutKey(cmd.shortcut)] : []),
        ...[cmd.slash, ...cmd.aliases ?? []].flatMap(s => s ? ['slash ' + s.trim().toLowerCase()] : []),
      ]);
      const duplicate = keys.find(key => claimed.has(key));
      if (duplicate) incompatible = 'Duplicate ' + duplicate;
      else keys.forEach(key => claimed.add(key));
    }
    rows.push({ manifest, source, state, enabled, incompatible, version, capabilities, domains,
      active: enabled && !incompatible && domain !== null && domains.includes(domain) });
  }
  builtins.forEach(p => register(p, 'builtin'));
  for (const entry of config.plugins) {
    // Never spread runtime data into an executable contribution.
    const { id, name, version, apiVersion, domains, capabilities, panels } = entry;
    if (!Array.isArray(panels) || !panels.length || panels.some(p => p?.type !== 'iframe')) continue;
    register({ id, name, version, apiVersion, domains, capabilities,
      panels: panels.map(p => ({ type: 'iframe', id: p.id, title: p.title || name, url: p.url })) }, 'user');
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

export function slashCommands<T extends { slash?: string; aliases?: readonly string[] }>(commands: T[], prefix = '') {
  return commands.flatMap(command => [command.slash, ...command.aliases ?? []].flatMap(label =>
    label?.toLowerCase().startsWith(prefix.toLowerCase()) ? [{ ...command, label }] : []));
}
